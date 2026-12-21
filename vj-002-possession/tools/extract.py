"""Extract just the skeleton, bare hands and two motion tracks from the source GLB."""

import json
import struct

import numpy as np
from pathlib import Path


class Tracks:
    def __init__(self, path):
        blob = path.read_bytes()
        json_end = 20 + struct.unpack_from("<I", blob, 12)[0]
        document = json.loads(blob[20:json_end])

        def array(index):
            accessor = document["accessors"][index]
            view = document["bufferViews"][accessor["bufferView"]]
            offset = json_end + 8 + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
            dtype = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[accessor["componentType"]]
            dims = {"VEC3": 3, "VEC4": 4, "MAT4": 16, "SCALAR": 1}[accessor["type"]]
            count = accessor["count"]
            return np.frombuffer(blob, dtype, count * dims, offset).reshape(count, dims)

        skin = document["skins"][0]
        nodes = document["nodes"]
        joint_nodes = skin["joints"]
        self.names = {nodes[node]["name"].removeprefix("mixamorig:"): i
                      for i, node in enumerate(joint_nodes)}
        self.parent = np.full(len(joint_nodes), -1, dtype=int)
        for i, node in enumerate(joint_nodes):
            for child in nodes[node].get("children", []):
                self.parent[joint_nodes.index(child)] = i
        self.order = [self.names["Hips"]]
        for parent in self.order:
            self.order.extend(np.flatnonzero(self.parent == parent))
        self.inverse_bind = array(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
        positions, joints, weights, faces = [], [], [], []
        for node in nodes:
            if node["name"] != "Skin_original":
                continue
            for primitive in document["meshes"][node["mesh"]]["primitives"]:
                attrs = primitive["attributes"]
                faces.append(array(primitive["indices"]).astype(int).reshape(-1, 3) + sum(map(len, positions)))
                positions.append(array(attrs["POSITION"]))
                joints.append(array(attrs["JOINTS_0"]))
                weights.append(array(attrs["WEIGHTS_0"]))
        self.faces = np.concatenate(faces)
        self.joints = np.concatenate(joints)
        vertices = np.concatenate(positions)
        homogeneous = np.column_stack((vertices, np.ones(len(vertices))))
        self.weighted = homogeneous[:, None, :] * np.concatenate(weights)[:, :, None]
        self.clips = {}
        for clip in document["animations"]:
            if clip["name"] not in ("Walk", "Idle"):
                continue
            # The exporter bakes all moving joints onto the same sample grid.
            times = array(clip["samplers"][0]["input"]).ravel()
            pose = np.zeros((len(times), len(joint_nodes), 7))
            pose[:, :, 6] = 1
            for channel in clip["channels"]:
                target = channel["target"]
                if target["path"] == "scale":
                    continue
                sampler = clip["samplers"][channel["sampler"]]
                values = array(sampler["output"])
                joint = joint_nodes.index(target["node"])
                cols = slice(0, 3) if target["path"] == "translation" else slice(3, 7)
                if sampler["interpolation"] == "STEP" and len(values) == 2:
                    values = values[:1]
                elif not np.array_equal(array(sampler["input"]).ravel(), times):
                    raise ValueError("Expected uniformly baked tracks")
                pose[:, joint, cols] = values
            self.clips[clip["name"]] = times, pose


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("glb", type=Path)
    args = parser.parse_args()
    actor = Tracks(args.glb)
    root = Path(__file__).resolve().parents[1]
    np.savez_compressed(root / "assets" / "motion.npz",
                        names=list(actor.names), parent=actor.parent, order=actor.order,
                        inverse_bind=actor.inverse_bind, joints=actor.joints,
                        weighted=actor.weighted, faces=actor.faces,
                        walk_time=actor.clips["Walk"][0], walk=actor.clips["Walk"][1],
                        idle_time=actor.clips["Idle"][0], idle=actor.clips["Idle"][1])
