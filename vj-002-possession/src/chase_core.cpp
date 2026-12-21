#include "chase_core.h"

// The Arduino build optimises for size; this file is the hot loop.
#ifdef ARDUINO
#pragma GCC optimize("O2")
#endif

#include <initializer_list>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#ifdef CHASE_PROFILE
#include <chrono>
#endif

namespace chase {
#ifdef CHASE_PROFILE
Profile profile;
namespace {
struct Timed {
    double& into;
    std::chrono::steady_clock::time_point start = std::chrono::steady_clock::now();
    explicit Timed(double& d) : into(d) {}
    ~Timed() { into += std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count(); }
};
}  // namespace
#define TIMED(field) Timed timed_(profile.field)
#define COUNT(field, n) (profile.field += (n))
#else
#define TIMED(field)
#define COUNT(field, n)
#endif
namespace {

constexpr int Cell = 4, CellsX = Width / Cell, CellsY = Height / Cell, Cells = CellsX * CellsY;
constexpr int Coarse = 8, CoarseX = Width / Coarse, CoarseY = Height / Coarse, Coarses = CoarseX * CoarseY;
constexpr int HalfX = Width / 2, HalfY = Height / 2;
constexpr float Pi = 3.14159265f;
constexpr float Unity = 128;
constexpr float CellMm = Cell / 1.7f;      // 1700 px per metre on the glass
constexpr float CoarseMm = Coarse / 1.7f;
constexpr float InkLight = 52, InkPass = 0.32f;
constexpr float HomeX = 64, HomeY = 268;  // where it waits, low on the left, deep in the fog
constexpr float IdleGap = 300;            // mm: a faint shape, only just there
constexpr float Lost = 0.12f;             // s without touch before the pen counts as gone
constexpr float Near = 40;                // px around the pen and fingertip that update every frame
constexpr int Budget = 60;                // most tiles a frame for the rest, most changed first
constexpr int Ceiling = 140;              // more, but only for tiles badly behind, whatever pace() says
// Behind by this much a tile would show as a block on the smooth glass.
constexpr int BehindFloor = 5;
constexpr int LeastBudget = 12;
constexpr int Sweep = 6;                  // tiles a frame brought up to date from only a little behind
constexpr float TargetMs = 30;            // frame time pace() steers the budget towards
// Below these the sheet's light (1/4096) or movement (px) would not change a
// level on the screen, so tiles under them stay on the quick path.
constexpr int FaceFloor = 48, GlintFloor = 96;
constexpr float WarpFloor = 0.05f;
constexpr int16_t NoCap = -32768;         // cap_ where the open hand holds nothing
constexpr float Grip = 0.85f;             // share of the fingertip's motion the sheet follows
constexpr float ShoulderX = -20, ShoulderY = 440;  // px: the arm reaches in from below the screen

// Approach, as offsets in px from the pen and gap in mm. It flinches, comes
// halfway, hangs back, comes close, loses its nerve, then touches.
constexpr Key Approach[] = {{1.30f, -40, 30, 100}, {1.85f, -27, 37, 112}, {2.50f, -8, 12, 24},
                            {2.85f, -13, 17, 40}, {3.40f, 0, 0, 0}};
constexpr float Flinch = 0.30f;
// Called back while leaving, it hurries straight back.
constexpr Key Return[] = {{0.55f, -5, 7, 10}, {0.80f, 0, 0, 0}};
// Retreat, as offsets from where it was when the pen left, in px and in mm
// further back. It peels off, freezes, almost comes back, thinks better of it
// and sinks home (the last key).
constexpr Key Retreat[] = {{0.35f, 1, 5, 5}, {0.75f, 0, 8, 7}, {1.00f, 2, 3, 3}, {1.30f, -3, 11, 15}, {3.00f, 0, 0, 0}};
// The palm leaves the same way, slower: it comes unstuck, clings once more,
// peels away and sinks, heavily, since all of the screen changes as it goes;
// the last two keys are home, where it turns back into the knocking hand far
// in the fog.
constexpr Key PalmRetreat[] = {{0.55f, 2, 5, 4}, {1.05f, 3, 6, 1}, {1.70f, 0, 12, 16}, {2.90f, -6, 20, 55},
                               {4.80f, 0, 0, 0}, {6.00f, 0, 0, 0}};
constexpr float PalmFar = 300, FarGap = 330;  // mm: the palm's furthest sprite, and where it turns
constexpr float OpenGap = 1.5f;           // mm: it unfolds just off the glass, as rendered
constexpr float HoldStill = 5;            // s the pen must rest before the hand opens
constexpr float Rested = 12;              // px within which the pen counts as resting
// Unfolding, as (s, openness): it opens halfway, hesitates, then lays flat.
constexpr float Unfold[][2] = {{0.45f, 0}, {1.15f, 0.42f}, {1.50f, 0.48f}, {2.25f, 1}};
constexpr float CloseTime = 1.25f;        // s to fold back

// Light from the upper left, as in the film.
float lightX, lightY, lightZ, halfX, halfY, halfZ, glintFloor;

// Inline helpers: on the ESP32 the library floorf, fmaxf and division are calls.
inline float clampf(float v, float lo, float hi) { return v < lo ? lo : (v > hi ? hi : v); }
inline int clampi(int v, int lo, int hi) { return v < lo ? lo : (v > hi ? hi : v); }
inline float maxf(float a, float b) { return a > b ? a : b; }
inline float minf(float a, float b) { return a < b ? a : b; }
inline bool empty(const Box& b) { return b.x1 < b.x0 || b.y1 < b.y0; }
inline Box grown(const Box& b, int by, int nx, int ny) {
    if (empty(b)) return b;
    return {b.x0 - by > 0 ? b.x0 - by : 0, b.y0 - by > 0 ? b.y0 - by : 0, b.x1 + by < nx ? b.x1 + by : nx - 1,
            b.y1 + by < ny ? b.y1 + by : ny - 1};
}
inline Box around(int i, int j, int by, int nx, int ny) {
    return {clampi(i - by, 0, nx - 1), clampi(j - by, 0, ny - 1), clampi(i + by, 0, nx - 1), clampi(j + by, 0, ny - 1)};
}
inline void include(Box& b, const Box& c) {
    if (empty(c)) return;
    if (empty(b)) {
        b = c;
        return;
    }
    b.x0 = c.x0 < b.x0 ? c.x0 : b.x0, b.y0 = c.y0 < b.y0 ? c.y0 : b.y0;
    b.x1 = c.x1 > b.x1 ? c.x1 : b.x1, b.y1 = c.y1 > b.y1 ? c.y1 : b.y1;
}
inline int floori(float v) {
    const int i = int(v);
    return v < i ? i - 1 : i;
}

float smooth(float t) {
    t = clampf(t, 0, 1);
    return t * t * (3 - 2 * t);
}

float ease(float a, float b, float t) { return smooth((t - a) / (b - a)); }

uint16_t read16(const uint8_t* p) { return uint16_t(p[0] | p[1] << 8); }
uint32_t read32(const uint8_t* p) { return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24; }

// Bilinear sample of a cell-centred grid with spacing px, at pixel coordinates.
inline float sample(const float* grid, int nx, int ny, float spacing, float x, float y) {
    const float gx = clampf(x * (1 / spacing) - 0.5f, 0, nx - 1.001f);
    const float gy = clampf(y * (1 / spacing) - 0.5f, 0, ny - 1.001f);
    const int ix = int(gx), iy = int(gy);
    const float fx = gx - ix, fy = gy - iy;
    const float* p = grid + iy * nx + ix;
    const float top = p[0] + (p[1] - p[0]) * fx;
    const float bottom = p[nx] + (p[nx + 1] - p[nx]) * fx;
    return top + (bottom - top) * fy;
}

// A sprite image, zero outside, at 16.16 image coordinates, times 256.
inline int tap(const uint8_t* image, int w, int h, int32_t U, int32_t V) {
    const int iu = U >> 16, iv = V >> 16;
    const int fu = (U >> 8) & 255, fv = (V >> 8) & 255;
    if (unsigned(iu) < unsigned(w - 1) && unsigned(iv) < unsigned(h - 1)) {
        const uint8_t* p = image + iv * w + iu;
        const int top = p[0] * (256 - fu) + p[1] * fu;
        const int bottom = p[w] * (256 - fu) + p[w + 1] * fu;
        return (top * (256 - fv) + bottom * fv + 128) >> 8;
    }
    if (iu < -1 || iv < -1 || iu >= w || iv >= h) return 0;
    auto at = [&](int x, int y) -> int { return (x < 0 || y < 0 || x >= w || y >= h) ? 0 : image[y * w + x]; };
    const int top = at(iu, iv) * (256 - fu) + at(iu + 1, iv) * fu;
    const int bottom = at(iu, iv + 1) * (256 - fu) + at(iu + 1, iv + 1) * fu;
    return (top * (256 - fv) + bottom * fv + 128) >> 8;
}

// Skin depth in mm from a depth map at cell coordinates; far where there is none.
constexpr float NoSkin = 64;
float skinMm[256];  // per byte of a depth map
inline float depthAt(const uint8_t* map, int w, int h, float u, float v) {
    const int iu = floori(u), iv = floori(v);
    const float ax = u - iu, ay = v - iv;
    float a, b, c, d;
    if (unsigned(iu) < unsigned(w - 1) && unsigned(iv) < unsigned(h - 1)) {
        const uint8_t* p = map + iv * w + iu;
        if ((p[0] & p[1] & p[w] & p[w + 1]) == 255) return NoSkin;
        a = skinMm[p[0]], b = skinMm[p[1]], c = skinMm[p[w]], d = skinMm[p[w + 1]];
    } else {
        if (iu < -1 || iv < -1 || iu >= w || iv >= h) return NoSkin;
        auto at = [&](int x, int y) -> float {
            return (x < 0 || y < 0 || x >= w || y >= h) ? NoSkin : skinMm[map[y * w + x]];
        };
        a = at(iu, iv), b = at(iu + 1, iv), c = at(iu, iv + 1), d = at(iu + 1, iv + 1);
    }
    const float top = a + (b - a) * ax, bottom = c + (d - c) * ax;
    return top + (bottom - top) * ay;
}

// Same, but clamped at the edges, for the sharp fingertip windows.
float sampleClamped(const uint8_t* image, int size, float u, float v) {
    u = clampf(u, 0, size - 1.001f);
    v = clampf(v, 0, size - 1.001f);
    const int iu = int(u), iv = int(v);
    const float ax = u - iu, ay = v - iv;
    const uint8_t* p = image + iv * size + iu;
    const float top = p[0] + (p[1] - p[0]) * ax;
    const float bottom = p[size] + (p[size + 1] - p[size]) * ax;
    return top + (bottom - top) * ay;
}

// Interpolate one channel of a cell-centred grid with spacing px to the 256
// pixels of a tile. Pixel p of the tile lies between local cells
// (p + spacing / 2) / spacing and the next, counting from one before the tile.
template <typename T>
void lerpGrid(const T* grid, int nx, int ny, int spacing, float scale, int tx, int ty, float* out) {
    const int per = Tile / spacing, base = per * tx - 1, baseY = per * ty - 1;
    const float inverse = 1.f / spacing;
    int cx[6];
    for (int c = 0; c < per + 2; ++c) cx[c] = clampi(base + c, 0, nx - 1);
    float rows[Tile][6];
    for (int py = 0; py < Tile; ++py) {
        const int k = (py + spacing / 2) / spacing;
        const float f = (py + 0.5f + spacing * 0.5f) * inverse - k;
        const T* r0 = grid + clampi(baseY + k, 0, ny - 1) * nx;
        const T* r1 = grid + clampi(baseY + k + 1, 0, ny - 1) * nx;
        for (int c = 0; c < per + 2; ++c) rows[py][c] = (float(r0[cx[c]]) * (1 - f) + float(r1[cx[c]]) * f) * scale;
    }
    int ks[Tile];
    float fs[Tile];
    for (int px = 0; px < Tile; ++px) {
        ks[px] = (px + spacing / 2) / spacing;
        fs[px] = (px + 0.5f + spacing * 0.5f) * inverse - ks[px];
    }
    for (int py = 0; py < Tile; ++py)
        for (int px = 0; px < Tile; ++px) {
            const float* r = rows[py] + ks[px];
            out[py * Tile + px] = r[0] + (r[1] - r[0]) * fs[px];
        }
}

enum : uint8_t { Warp = 1, Shade = 2, Dots = 4, Dark = 8, TipWindow = 16 };

}  // namespace

struct Chase::Work {
    // The bezel's shading mask.
    float bezelX[Width], bezelY[Height];
    // Level of the dots' ink at the tile corners: it reflects room light, so
    // it is dimmer where the backlit pane is brighter.
    float inkNode[(TilesX + 1) * (TilesY + 1)];
    uint8_t quantized[1024];  // level for twice the composed value
    uint8_t darkLevel[256];   // level for shadow alone over clear glass
    // Per 8 px cell: what a tile over it needs, and a summary of the sheet.
    uint8_t cellFlag[Coarses];
    int cellSig[Coarses];
    uint8_t pressed[Coarses];  // 8 px cells the open hand presses
    // One tile's channels while it is composed.
    float facing[Tile * Tile], glint[Tile * Tile], ux[Tile * Tile], uy[Tile * Tile];
    uint8_t tile[Tile * Tile];
    // Per tile: sending order, how far the screen is behind, and so on.
    uint16_t order[Tiles], candidates[Tiles];
    float distance[Tiles];
    int totals[Tiles];
    bool isNear[Tiles], darkAny[Tiles];
    uint8_t darkErr[Tiles];   // largest change of the shadow since the tile was sent
    int memSig[Tiles], memShown[Tiles];  // a summary of the sheet there, now and when sent
};

const char* Chase::name(State state) {
    switch (state) {
        case State::Idle: return "idle";
        case State::Approach: return "approach";
        case State::Track: return "track";
        case State::Linger: return "linger";
        case State::Retreat: return "retreat";
        case State::Visit: return "visit";
        case State::Open: return "open";
        case State::Palm: return "palm";
        case State::Close: return "close";
    }
    return "?";
}

bool Chase::begin(const uint8_t* hand, size_t size, uint8_t* shown) {
    end();
    // "KHN2", count, tip half size, depth cell; then 32 bytes a sprite, by
    // set, gaps falling and openness rising (tools/chase.py, save_sprites).
    // A file without palm offsets reads them as zero, and the hand folds
    // about its anchor.
    if (size < 16 || memcmp(hand, "KHN2", 4) != 0) return false;
    spriteCount_ = read16(hand + 4);
    tipHalf_ = read16(hand + 6);
    depthCell_ = read16(hand + 8);
    if (spriteCount_ < 2 * Sets || spriteCount_ > 40 || depthCell_ == 0 || size < 16 + 32u * spriteCount_)
        return false;
    for (int& c : setCount_) c = 0;
    for (int i = 0; i < spriteCount_; ++i) {
        const uint8_t* e = hand + 16 + 32 * i;
        Sprite& s = sprites_[i];
        s.set = e[2];
        s.key = int16_t(read16(e)) / (s.set == Opening ? 1000.f : 10.f);
        s.scale = e[3];
        s.width = read16(e + 4);
        s.height = read16(e + 6);
        s.left = int16_t(read16(e + 8));
        s.up = int16_t(read16(e + 10));
        const uint32_t image = read32(e + 12), tip = read32(e + 16), depth = read32(e + 20);
        s.depthWidth = read16(e + 24);
        s.depthHeight = read16(e + 26);
        s.palmX = int16_t(read16(e + 28)) * 0.25f;
        s.palmY = int16_t(read16(e + 30)) * 0.25f;
        if (s.set >= Sets || s.scale == 0 || s.width < 2 || s.height < 2) return false;
        if (image + uint32_t(s.width) * s.height > size) return false;
        if (tip && tip + 4u * tipHalf_ * tipHalf_ > size) return false;
        if (depth && depth + uint32_t(s.depthWidth) * s.depthHeight > size) return false;
        if (i > 0) {
            const Sprite& p = sprites_[i - 1];
            if (s.set < p.set) return false;
            if (s.set == p.set && (s.set == Opening ? s.key <= p.key : s.key >= p.key)) return false;
        }
        if (!setCount_[s.set]) setStart_[s.set] = i;
        ++setCount_[s.set];
        s.image = hand + image;
        s.tip = tip ? hand + tip : nullptr;
        s.depth = depth ? hand + depth : nullptr;
    }
    for (int c : setCount_)
        if (c < 2) return false;

    bulge_ = static_cast<float*>(calloc(Cells, sizeof(float)));
    facing_ = static_cast<int16_t*>(calloc(Cells, sizeof(int16_t)));
    glint_ = static_cast<int16_t*>(calloc(Cells, sizeof(int16_t)));
    pullX_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    pullY_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    soft_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    dragX_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    dragY_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    memory_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    radius_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    invX_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    invY_ = static_cast<float*>(calloc(Coarses, sizeof(float)));
    cap_ = static_cast<int16_t*>(malloc(Cells * sizeof(int16_t)));
    dark_ = static_cast<uint8_t*>(calloc(HalfX * HalfY, 1));
    darkShown_ = static_cast<uint8_t*>(calloc(HalfX * HalfY, 1));
    tipBlend_ = static_cast<uint8_t*>(calloc(4 * tipHalf_ * tipHalf_ + 1, 1));
    work_ = static_cast<Work*>(calloc(1, sizeof(Work)));
    if (!bulge_ || !facing_ || !glint_ || !pullX_ || !pullY_ || !soft_ || !dragX_ || !dragY_ || !memory_ ||
        !radius_ || !invX_ || !invY_ || !cap_ || !dark_ || !darkShown_ || !tipBlend_ || !work_) {
        end();
        return false;
    }
    shown_ = shown;
    Work& k = *work_;

    const float n = sqrtf(0.25f + 0.3025f + 0.4489f);
    lightX = -0.5f / n, lightY = 0.55f / n, lightZ = 0.67f / n;
    const float h = sqrtf(lightX * lightX + lightY * lightY + (lightZ + 1) * (lightZ + 1));
    halfX = lightX / h, halfY = lightY / h, halfZ = (lightZ + 1) / h;
    glintFloor = powf(halfZ, 40);
    for (int x = 0; x < Width; ++x) k.bezelX[x] = ease(1, 7, float(x < Width - 1 - x ? x : Width - 1 - x));
    for (int y = 0; y < Height; ++y) k.bezelY[y] = ease(1, 7, float(y < Height - 1 - y ? y : Height - 1 - y));
    for (int j = 0; j <= TilesY; ++j) {
        for (int i = 0; i <= TilesX; ++i) {
            const float x = i * Tile - 0.5f, y = j * Tile - 0.5f;
            const float dx = (x - 122) / 170, dy = (y - 128) / 215;
            float plate = 74 + 132 * expf(-dx * dx - dy * dy);
            plate -= 22 * (y / Height) * (y / Height) + 6 * (x / Width) * (x / Width);
            k.inkNode[j * (TilesX + 1) + i] = Unity * InkLight / plate;
        }
    }
    for (int i = 0; i < 1024; ++i) {
        const int q = int(floorf((i * 0.5f - Unity) / 3 + 0.5f));
        k.quantized[i] = uint8_t(clampi(int(Unity) + 3 * q, 2, 254));
    }
    for (int d = 0; d < 256; ++d) k.darkLevel[d] = k.quantized[clampi(int(2 * Unity * (1 - d / 255.f)), 0, 1023)];

    // Where the hand's body lies from the fingertip in the sprite at contact,
    // and the forearm from the flat palm's centre.
    {
        int index;
        float weight;
        pick(Finger, 0, index, weight);
        const Sprite& r = sprites_[index + (weight > 0.5f)];
        double sum = 0, sx = 0, sy = 0;
        for (int y = 0; y < r.height; ++y) {
            for (int x = 0; x < r.width; ++x) {
                const double w = double(r.image[y * r.width + x]) * r.image[y * r.width + x];
                sum += w;
                sx += w * ((x + 0.5) * r.scale - r.left);
                sy += w * ((y + 0.5) * r.scale - r.up);
            }
        }
        restAngle_ = sum > 0 ? float(atan2(sy, sx)) : 2.1f;
        restLength_ = sum > 0 ? float(sqrt(sx * sx + sy * sy) / sum) : 75;
        pick(Flat, 0, index, weight);
        const Sprite& f = sprites_[index + (weight > 0.5f)];
        sum = sx = sy = 0;
        for (int y = 0; y < f.height; ++y) {
            const double dy = (y + 0.5) * f.scale - f.up;
            if (dy < 70) continue;  // below the palm: the wrist and forearm
            for (int x = 0; x < f.width; ++x) {
                const double w = double(f.image[y * f.width + x]) * f.image[y * f.width + x];
                sum += w;
                sx += w * ((x + 0.5) * f.scale - f.left);
                sy += w * dy;
            }
        }
        armAngle_ = sum > 0 ? float(atan2(sy, sx)) : 1.6f;
    }
    for (int c = 0; c < Cells; ++c) cap_[c] = NoCap;
    for (int d = 0; d < 256; ++d) skinMm[d] = d == 255 ? NoSkin : d * 0.25f;

    state_ = previous_ = State::Idle;
    clock_ = since_ = 0;
    tipX_ = HomeX, tipY_ = HomeY, velX_ = velY_ = 0;
    lastTipX_ = tipX_, lastTipY_ = tipY_, motionX_ = motionY_ = 0;
    {
        const float sx = ShoulderX - tipX_, sy = ShoulderY - tipY_, n = sqrtf(sx * sx + sy * sy);
        wristX_ = tipX_ + restLength_ * sx / n, wristY_ = tipY_ + restLength_ * sy / n;
        wristVX_ = wristVY_ = 0;
    }
    idleFor_ = relaxDue_ = 0;
    breathGain_ = open_ = fade_ = penStill_ = rubClock_ = rubGain_ = rubAngle_ = 0;
    box_ = capBox_ = dragBox_ = memBox_ = Box{};
    budget_ = Budget, bound_ = false;
    nextVisit_ = 8 + 4 * random();
    body(0.001f);
    gap_ = signed_ = IdleGap, press_ = still_ = 0;
    havePen_ = raw_ = stuck_ = false, missing_ = 1, penVX_ = penVY_ = 0;
    darkBox_[0] = darkBox_[1] = 0, darkBox_[2] = darkBox_[3] = -1;
    tipA_ = tipB_ = tipWeight_ = -1;
    choose();
    return true;
}

void Chase::end() {
    for (void* p : {static_cast<void*>(bulge_), static_cast<void*>(facing_), static_cast<void*>(glint_),
                    static_cast<void*>(pullX_), static_cast<void*>(pullY_), static_cast<void*>(soft_),
                    static_cast<void*>(dragX_), static_cast<void*>(dragY_), static_cast<void*>(memory_),
                    static_cast<void*>(radius_), static_cast<void*>(invX_), static_cast<void*>(invY_),
                    static_cast<void*>(cap_), static_cast<void*>(dark_), static_cast<void*>(darkShown_),
                    static_cast<void*>(tipBlend_), static_cast<void*>(work_)}) {
        free(p);
    }
    bulge_ = pullX_ = pullY_ = soft_ = dragX_ = dragY_ = memory_ = radius_ = invX_ = invY_ = nullptr;
    facing_ = glint_ = cap_ = nullptr;
    dark_ = darkShown_ = tipBlend_ = nullptr;
    work_ = nullptr;
    shown_ = nullptr;
}

// ---------------------------------------------------------------- behaviour

void Chase::begin(State next) {
    state_ = next;
    since_ = 0;
    gapFrom_ = gap_, pressFrom_ = press_, openFrom_ = open_;
    if (next == State::Approach) {
        const float hx = tipX_ - penX_, hy = tipY_ - penY_;
        keys_ = 0;
        script_[keys_++] = {0, hx, hy, gap_};
        if (previous_ == State::Retreat || previous_ == State::Visit) {
            const float stretch = 1 + (gap_ > 0 ? gap_ : 0) / 150;
            for (const Key& k : Return) script_[keys_++] = {k.t * stretch, k.x, k.y, k.gap};
        } else {
            script_[keys_++] = {Flinch, hx * 0.96f, hy * 0.96f, gap_ + 25};
            for (const Key& k : Approach) script_[keys_++] = k;
        }
    } else if (next == State::Retreat) {
        anchorX_ = tipX_, anchorY_ = tipY_;
        const float back = gap_ > 0 ? gap_ : 0;
        keys_ = 0;
        script_[keys_++] = {0, 0, 0, gap_};
        if (open_ > 0) {
            const int count = sizeof PalmRetreat / sizeof PalmRetreat[0];
            for (int i = 0; i < count; ++i) {
                const Key& k = PalmRetreat[i];
                script_[keys_++] = i + 2 < count ? Key{k.t, k.x, k.y, k.gap + back}
                                                 : Key{k.t, HomeX - anchorX_, HomeY - anchorY_,
                                                       i + 1 < count ? PalmFar : FarGap};
            }
        } else {
            const int count = sizeof Retreat / sizeof Retreat[0];
            for (int i = 0; i < count; ++i) {
                const Key& k = Retreat[i];
                script_[keys_++] = i + 1 < count ? Key{k.t, k.x, k.y, k.gap + back}
                                                 : Key{k.t, HomeX - anchorX_, HomeY - anchorY_, IdleGap};
            }
        }
    } else if (next == State::Track) {
        if (previous_ == State::Approach) stuck_ = true;  // it has just arrived on the pen
        if (previous_ == State::Close) stuck_ = false;
    } else if (next == State::Close) {
        // It folds about the palm, which stays where it is.
        float px, py;
        palmFrom(open_, px, py);
        baseX_ = tipX_ + forward_[0] * px + forward_[1] * py;
        baseY_ = tipY_ + forward_[2] * px + forward_[3] * py;
    } else if (next == State::Palm) {
        open_ = 1;
        baseX_ = tipX_, baseY_ = tipY_;
        velX_ = velY_ = 0;
    } else if (next == State::Idle) {
        idleFor_ = 0;
        nextVisit_ = 8 + 4 * random();
        open_ = fade_ = 0;  // far in the fog it is the knocking hand again
        rubGain_ = rubAngle_ = 0;
    }
    if (next == State::Approach || next == State::Retreat) velX_ = velY_ = 0;
}

float Chase::random() {
    rng_ ^= rng_ << 13;
    rng_ ^= rng_ >> 17;
    rng_ ^= rng_ << 5;
    return (rng_ >> 8) * (1.f / 16777216);
}

// Left alone for a while, it comes up somewhere to remind you it is there:
// it surfaces and looks, or taps twice, or presses and drags a smear, then
// sinks back into the fog.
void Chase::beginVisit() {
    state_ = State::Visit;
    since_ = 0;
    const float px = 50 + 140 * random(), py = 60 + 190 * random();
    const float homeX = HomeX + 24 * (random() - 0.5f), homeY = HomeY + 16 * (random() - 0.5f);
    keys_ = 0;
    script_[keys_++] = {0, tipX_, tipY_, gap_};
    const int kind = int(random() * 3);
    if (kind == 0) {
        const Key keys[] = {{1.8f, px - 12, py + 16, 70}, {2.6f, px, py, 44}, {3.4f, px + 5, py - 3, 40},
                            {4.1f, px - 3, py + 5, 52}, {5.9f, homeX, homeY, IdleGap}};
        for (const Key& k : keys) script_[keys_++] = k;
    } else if (kind == 1) {
        const Key keys[] = {{1.6f, px - 6, py + 10, 30}, {2.1f, px, py, 12}, {2.25f, px, py, -0.6f},
                            {2.45f, px, py, 5}, {2.85f, px, py, 5}, {2.98f, px + 1, py + 1, -0.9f},
                            {3.2f, px, py, 9}, {3.8f, px - 3, py + 6, 20}, {5.6f, homeX, homeY, IdleGap}};
        for (const Key& k : keys) script_[keys_++] = k;
    } else {
        const float turn = 2 * Pi * random();
        const float ex = clampf(px + 44 * cosf(turn), 24, Width - 24), ey = clampf(py + 44 * sinf(turn), 24, Height - 24);
        const Key keys[] = {{1.6f, px - 8, py + 12, 28}, {2.3f, px, py, 2}, {2.7f, px, py, -1.6f},
                            {4.0f, ex, ey, -2.0f}, {4.4f, ex, ey, 4}, {4.9f, ex - 4, ey + 8, 18},
                            {6.6f, homeX, homeY, IdleGap}};
        for (const Key& k : keys) script_[keys_++] = k;
    }
}

// The arm reaches in from a shoulder below the screen, so the hand turns as it
// crosses it. The wrist follows on a slow spring: when the fingertip is
// dragged, the hand bends and stretches before it catches up. It sways and
// breathes a little, slowly.
void Chase::body(float dt) {
    const float sx = ShoulderX - tipX_, sy = ShoulderY - tipY_, n = sqrtf(sx * sx + sy * sy);
    const float wantX = tipX_ + restLength_ * sx / n, wantY = tipY_ + restLength_ * sy / n;
    const float omega = 2 * Pi * 0.75f, zeta = 0.7f;
    const int steps = int(ceilf(dt / 0.01f));
    const float h = dt / steps;
    for (int i = 0; i < steps; ++i) {
        wristVX_ += (omega * omega * (wantX - wristX_) - 2 * zeta * omega * wristVX_) * h;
        wristVY_ += (omega * omega * (wantY - wristY_) - 2 * zeta * omega * wristVY_) * h;
        wristX_ += wristVX_ * h;
        wristY_ += wristVY_ * h;
    }
    float rx = wristX_ - tipX_, ry = wristY_ - tipY_;
    float r = sqrtf(rx * rx + ry * ry);
    const float reach = clampf(r, 0.82f * restLength_, 1.3f * restLength_);
    if (r > 0 && reach != r) {
        rx *= reach / r, ry *= reach / r, r = reach;
        wristX_ = tipX_ + rx, wristY_ = tipY_ + ry;
    }
    const float t = clock_;
    float angle = atan2f(ry, rx) + 0.031f * (sinf(2 * Pi * 0.31f * t) + 0.6f * sinf(2 * Pi * 0.53f * t + 1.3f));
    float stretch = clampf(r / restLength_ * (1 + 0.015f * sinf(2 * Pi * 0.23f * t)), 0.85f, 1.25f);
    // Opening, the hand settles into the frame it was rendered in, turned only by its rubbing.
    const float o = open_ * (1 - fade_);
    if (o > 0) {
        float d = restAngle_ + rubAngle_ - angle;
        while (d > Pi) d -= 2 * Pi;
        while (d < -Pi) d += 2 * Pi;
        angle += d * o;
        stretch += (1 - stretch) * o;
    }
    // forward = R(angle) diag(stretch, 1 / sqrt(stretch)) R(-restAngle)
    const float along = stretch, across = 1 / sqrtf(stretch);
    const float ca = cosf(angle), sa = sinf(angle), cr = cosf(restAngle_), sr = sinf(restAngle_);
    const float m00 = along * cr, m01 = along * sr, m10 = -across * sr, m11 = across * cr;
    forward_[0] = ca * m00 - sa * m10, forward_[1] = ca * m01 - sa * m11;
    forward_[2] = sa * m00 + ca * m10, forward_[3] = sa * m01 + ca * m11;
    const float det = forward_[0] * forward_[3] - forward_[1] * forward_[2];
    inverse_[0] = forward_[3] / det, inverse_[1] = -forward_[1] / det;
    inverse_[2] = -forward_[2] / det, inverse_[3] = forward_[0] / det;
}

// The two sprites of a set either side of value, and the weight of the second.
void Chase::pick(int set, float value, int& index, float& weight) const {
    const int start = setStart_[set], count = setCount_[set];
    const Sprite* p = sprites_ + start;
    const bool falling = p[1].key < p[0].key;
    const float lo = falling ? p[count - 1].key : p[0].key, hi = falling ? p[0].key : p[count - 1].key;
    const float v = clampf(value, lo, hi);
    int i = 0;
    while (i < count - 2 && (falling ? p[i + 1].key >= v : p[i + 1].key <= v)) ++i;
    index = start + i;
    weight = clampf((p[i].key - v) / (p[i].key - p[i + 1].key), 0, 1);
}

// Where the palm centre shows from the anchor, unfolded this far, at 1x.
void Chase::palmFrom(float openness, float& x, float& y) const {
    int a;
    float w;
    pick(Opening, openness, a, w);
    x = sprites_[a].palmX + (sprites_[a + 1].palmX - sprites_[a].palmX) * w;
    y = sprites_[a].palmY + (sprites_[a + 1].palmY - sprites_[a].palmY) * w;
}

// The sprites to show: the knocking hand by its gap, then unfolding, then the
// flat palm by its gap; leaving as a palm, the palm far away fading into the
// knocking hand further still.
void Chase::choose() {
    int a;
    float w;
    if (open_ <= 0) {
        pick(Finger, signed_, a, w);
        spriteA_ = a, spriteB_ = a + 1, spriteWeight_ = w;
    } else if (open_ < 1) {
        pick(Opening, open_, a, w);
        spriteA_ = a, spriteB_ = a + 1, spriteWeight_ = w;
    } else if (fade_ <= 0) {
        pick(Flat, signed_, a, w);
        spriteA_ = a, spriteB_ = a + 1, spriteWeight_ = w;
    } else {
        int b;
        float v;
        pick(Flat, PalmFar, a, w);
        pick(Finger, FarGap, b, v);
        spriteA_ = a + (w > 0.5f), spriteB_ = b + (v > 0.5f), spriteWeight_ = fade_;
    }
}

static void play(const Key* keys, int count, float t, float& x, float& y, float& gap) {
    for (int i = 0; i + 1 < count; ++i) {
        if (t <= keys[i + 1].t) {
            const Key &a = keys[i], &b = keys[i + 1];
            const float s = smooth((t - a.t) / (b.t - a.t));
            x = a.x + (b.x - a.x) * s;
            y = a.y + (b.y - a.y) * s;
            gap = a.gap + (b.gap - a.gap) * s;
            return;
        }
    }
    const Key& last = keys[count - 1];
    x = last.x, y = last.y, gap = last.gap;
}

void Chase::update(float dt, bool pressed, float x, float y) {
    if (!bulge_) return;
    dt = clampf(dt, 0.001f, 0.1f);
    clock_ += dt;
    since_ += dt;
    raw_ = pressed;
    if (pressed) {
        if (havePen_ && missing_ < Lost) {
            const float k = dt / 0.05f < 1 ? dt / 0.05f : 1;
            penVX_ += (clampf((x - penX_) / dt, -2000, 2000) - penVX_) * k;
            penVY_ += (clampf((y - penY_) / dt, -2000, 2000) - penVY_) * k;
        } else {
            penVX_ = penVY_ = 0;
        }
        penX_ = x, penY_ = y, havePen_ = true, missing_ = 0;
    } else {
        missing_ += dt;
        const float decay = expf(-dt / 0.05f);
        penVX_ *= decay, penVY_ *= decay;
    }
    const bool touched = havePen_ && missing_ < Lost;
    // How long the pen has rested on one spot.
    if (touched && (penX_ - restX_) * (penX_ - restX_) + (penY_ - restY_) * (penY_ - restY_) < Rested * Rested) {
        penStill_ += dt;
    } else {
        penStill_ = 0;
        restX_ = penX_, restY_ = penY_;
    }

    const State s = state_;
    previous_ = s;
    const float length = keys_ ? script_[keys_ - 1].t : 0;
    const bool flat = open_ >= 1;
    const float strayX = penX_ - baseX_, strayY = penY_ - baseY_, stray = strayX * strayX + strayY * strayY;
    if (touched && s == State::Retreat && flat) begin(State::Palm);
    else if (touched && (s == State::Idle || s == State::Retreat || s == State::Visit)) begin(State::Approach);
    else if (s == State::Visit && since_ >= length) begin(State::Idle);
    else if (s == State::Idle && idleFor_ > nextVisit_) beginVisit();
    else if (!touched && s == State::Approach) begin(State::Retreat);
    else if (touched && s == State::Approach && since_ >= length) begin(State::Track);
    else if (touched && s == State::Track && stuck_ && penStill_ > HoldStill && since_ > 1) begin(State::Open);
    else if (!touched && s == State::Track) begin(State::Linger);
    else if (touched && s == State::Open && stray > 28 * 28) begin(State::Close);
    else if (s == State::Open && since_ >= Unfold[3][0]) begin(touched ? State::Palm : State::Linger);
    else if (!touched && s == State::Palm) begin(State::Linger);
    else if (touched && s == State::Palm && stray > 34 * 34) begin(State::Close);
    else if (s == State::Close && since_ >= CloseTime) begin(touched ? State::Track : State::Linger);
    else if (touched && s == State::Linger) begin(flat ? State::Palm : State::Track);
    else if (s == State::Linger && since_ > (flat ? 1.4f : 0.9f)) begin(State::Retreat);
    else if (s == State::Retreat && since_ >= length) begin(State::Idle);

    float ox, oy;
    switch (state_) {
        case State::Idle: {
            const float k = dt / 1.2f < 1 ? dt / 1.2f : 1, t = clock_;
            tipX_ += (HomeX + 16 * sinf(0.37f * t) - tipX_) * k;
            tipY_ += (HomeY + 11 * sinf(0.29f * t + 1) - tipY_) * k;
            gap_ += (IdleGap + 30 * sinf(0.21f * t) - gap_) * k;
            press_ = 0;
            idleFor_ += dt;
            break;
        }
        case State::Visit:
            play(script_, keys_, since_, tipX_, tipY_, gap_);
            press_ = 0;
            break;
        case State::Approach:
            play(script_, keys_, since_, ox, oy, gap_);
            tipX_ = penX_ + ox, tipY_ = penY_ + oy;
            press_ = 0;
            break;
        case State::Retreat:
            play(script_, keys_, since_, ox, oy, gap_);
            tipX_ = anchorX_ + ox, tipY_ = anchorY_ + oy;
            press_ = press_ - dt * 10 > 0 ? press_ - dt * 10 : 0;
            if (open_ > 0) {
                // Far back in the fog it turns into the knocking hand again.
                const float turn = script_[keys_ - 2].t;
                fade_ = smooth((since_ - turn) / (length - turn));
                rubGain_ *= expf(-dt / 0.3f);
                rubAngle_ *= expf(-dt / 0.3f);
            }
            break;
        case State::Open: {
            // It comes off the glass a little and unfolds there, drifting to the pen.
            const float t = since_, g = smooth(t / Unfold[0][0]);
            gap_ = gapFrom_ + (OpenGap - gapFrom_) * g;
            press_ = pressFrom_ * (1 - g);
            open_ = 0;
            for (int i = 0; i + 1 < 4; ++i)
                if (t > Unfold[i][0])
                    open_ = Unfold[i][1] + (Unfold[i + 1][1] - Unfold[i][1]) *
                                               smooth((t - Unfold[i][0]) / (Unfold[i + 1][0] - Unfold[i][0]));
            if (touched) {
                const float k = minf(dt / 0.6f, 1);
                tipX_ += (penX_ - tipX_) * k, tipY_ += (penY_ - tipY_) * k;
            }
            baseX_ = tipX_, baseY_ = tipY_;
            break;
        }
        case State::Palm:
            open_ = 1;
            fade_ = maxf(0, fade_ - dt / 0.3f);
            nuzzle(dt, touched);
            break;
        case State::Close: {
            // Left behind, it is slow to let go: it peels off the glass and
            // folds back into the knocking hand where it is, and only then,
            // tracking, goes after the pen.
            const float t = since_;
            gap_ = gapFrom_ + (OpenGap - gapFrom_) * smooth(t / 0.35f);
            press_ = 0;
            open_ = openFrom_ * (1 - smooth((t - 0.2f) / (CloseTime - 0.3f)));
            fade_ = maxf(0, fade_ - dt / 0.3f);
            rubGain_ *= expf(-dt / 0.15f);
            rubAngle_ *= expf(-dt / 0.15f);
            {
                float px, py;
                palmFrom(open_, px, py);
                tipX_ = baseX_ - forward_[0] * px - forward_[1] * py;
                tipY_ = baseY_ - forward_[2] * px - forward_[3] * py;
            }
            break;
        }
        case State::Linger:
            if (open_ > 0) nuzzle(dt, false);
            else cling(dt, false);
            break;
        default:
            cling(dt, state_ == State::Track);
    }
    // It breathes while it rests against the glass.
    const bool close = state_ == State::Track || state_ == State::Linger || state_ == State::Palm;
    breathGain_ += ((close ? 1.f : 0.f) - breathGain_) * minf(dt / 0.3f, 1);
    // The open hand does not: it leans in instead (nuzzle), and that is all
    // the flat palm can show without the whole sheet changing every frame.
    const float breath = open_ > 0 ? 0 : breathGain_ * 0.4f * sinf(2 * Pi * 0.23f * clock_);
    signed_ = gap_ - press_ - breath;
    motionX_ = (tipX_ - lastTipX_) / dt, motionY_ = (tipY_ - lastTipY_) / dt;
    lastTipX_ = tipX_, lastTipY_ = tipY_;
    body(dt);
    choose();
    membrane(dt, touched);
}

// The palm flat on the glass, heavy, rubbing against it in slow bouts across
// the forearm, then leaning in between them, the way a cheek is pressed into
// a hand. Its base follows the pen, slowly. Without the pen it stays and
// stills, waiting.
void Chase::nuzzle(float dt, bool touched) {
    const float goal = touched && (state_ != State::Palm || since_ > 0.5f) ? 1.f : 0.f;
    rubGain_ += (goal - rubGain_) * minf(dt / 0.35f, 1);
    rubClock_ += dt;
    constexpr float Bout = 2.4f, Cycle = 3.6f, Edge = 0.4f;
    const float u = fmodf(rubClock_, Cycle);
    const float envelope = u < Bout ? smooth(u / Edge) * smooth((Bout - u) / Edge) : 0;
    const float stroke = envelope * sinf(2 * Pi * 0.8f * u);
    const float g = rubGain_;
    if (touched) {
        const float k = minf(dt / 0.7f, 1);
        baseX_ += (penX_ - baseX_) * k, baseY_ += (penY_ - baseY_) * k;
    }
    // Across the forearm, and a little along it, with a turn.
    const float ax = cosf(armAngle_), ay = sinf(armAngle_);
    const float across = 9 * g * stroke, along = 3 * g * envelope * cosf(2 * Pi * 1.6f * u);
    tipX_ = baseX_ - ay * across + ax * along;
    tipY_ = baseY_ + ax * across + ay * along;
    rubAngle_ = 0.05f * g * stroke;
    velX_ = velY_ = 0;
    // Pressed flat, and harder while it leans in between bouts. The fingertips
    // reach the glass first; past 5 mm the palm does too.
    const float want = -(5.5f + 2.5f * g * (1 - envelope));
    gap_ += (want - gap_) * minf(dt / 0.25f, 1);
    press_ = 0;
}

// Follow the pen like something wet that will not let go. The fingertip
// sticks to the sheet until the pen has pulled it a little way, then peels
// off and follows close behind, never leaving the glass, dragging the sheet.
void Chase::cling(float dt, bool tracking) {
    constexpr float Break = 10;    // px the pen must get away before the fingertip lets go
    constexpr float Settle = 3;    // px within which it sticks again
    constexpr float Lag = 0.2f;    // s: at steady speed it trails by speed x Lag
    constexpr float Heave = 0.08f; // s to get its weight moving
    constexpr float Top = 520;     // px/s
    float targetX = penX_, targetY = penY_;
    if (!tracking) {
        // Lost it: stay a moment, then feel forward a little along the last motion.
        const float n = sqrtf(penVX_ * penVX_ + penVY_ * penVY_);
        const float reach = n > 40 ? 12 * smooth((since_ - 0.45f) / 0.35f) / n : 0;
        targetX += reach * penVX_;
        targetY += reach * penVY_;
    }
    const float dx = targetX - tipX_, dy = targetY - tipY_;
    const float distance = sqrtf(dx * dx + dy * dy);
    if (stuck_ && distance > Break) stuck_ = false;
    if (stuck_) {
        velX_ = velY_ = 0;
    } else {
        float wantX = dx / Lag, wantY = dy / Lag;
        const float want = sqrtf(wantX * wantX + wantY * wantY);
        if (want > Top) wantX *= Top / want, wantY *= Top / want;
        const float k = dt / Heave < 1 ? dt / Heave : 1;
        velX_ += (wantX - velX_) * k;
        velY_ += (wantY - velY_) * k;
        tipX_ += velX_ * dt;
        tipY_ += velY_ * dt;
        if (distance < Settle && velX_ * velX_ + velY_ * velY_ < 30 * 30) stuck_ = true;
    }
    const float behind = sqrtf((penX_ - tipX_) * (penX_ - tipX_) + (penY_ - tipY_) * (penY_ - tipY_));
    // It keeps to the glass; only when left far behind does it come off a little.
    const float lift = tracking ? 4 * smooth((behind - 100) / 60) : 3 * smooth((since_ - 0.45f) / 0.3f);
    gap_ += (lift - gap_) * (dt / 0.12f < 1 ? dt / 0.12f : 1);
    const bool held = tracking && behind < 10;
    still_ = held ? still_ + dt : 0;
    // The longer the pen stays, the harder it presses.
    const float goal = held ? 1.5f + 6 * (1 - expf(-still_ / 2.5f)) : (tracking ? 1.2f : 0.0f);
    const float rate = dt / (goal > press_ ? 0.5f : 0.25f);
    press_ += (goal - press_) * (rate < 1 ? rate : 1);
}

// --------------------------------------------------------------- membrane

// No waves: the sheet creeps towards rest, so it never rings. The pen dents
// it from outside; the fingertip pushes it out from inside, and wins. Only
// where the sheet is not flat is it worked on: box_ holds that region.
void Chase::membrane(float dt, bool touched) {
    TIMED(membrane);
    const bool near = signed_ < 6;
    // The open hand holds the sheet out where its skin is, from its depth map.
    const bool palm = open_ > 0;
    buildCap();
    const bool capped = !empty(capBox_);
    // One relaxation step per 6 ms of real time, so the sheet settles at the
    // same pace whatever the frame rate; at most six a frame, so that a slow
    // frame does not make the next one slower still. A frame shorter than a
    // step still applies the pen and the fingertip.
    // Over a sheet as big as the open hand's, fewer: it settles more slowly.
    constexpr float Step = 0.006f;
    const Box last = grown(box_, 1, CellsX, CellsY);
    const int area = empty(last) ? 0 : (last.x1 - last.x0 + 1) * (last.y1 - last.y0 + 1);
    const int most = area > 0 ? clampi(9000 / area, 2, 6) : 6;
    relaxDue_ = minf(relaxDue_ + dt, most * Step);
    const int steps = int(relaxDue_ / Step);
    relaxDue_ -= steps * Step;
    COUNT(steps, steps);
    constexpr int Reach = 7;        // cells around the pen or fingertip a constraint can bind
    constexpr float Flat = 0.002f;  // mm nearer rest than this is rest
    const int pi = int(penX_ / Cell), pj = int(penY_ / Cell);
    const int ti = int(tipX_ / Cell), tj = int(tipY_ / Cell);
    static const float zeros[CellsX] = {};
    float above[CellsX + 2], current[CellsX + 2];
    for (int it = 0; it < (steps > 0 ? steps : 1); ++it) {
        if (steps > 0 && !empty(box_)) {
            // Diffuse over the box and one cell around it; further out the
            // sheet is flat and stays so. Track where it is still not flat.
            const Box r = grown(box_, 1, CellsX, CellsY);
            COUNT(cells, (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1));
            int lx = CellsX, ly = CellsY, hx = -1, hy = -1;
            for (int i = r.x0; i <= r.x1 + 2; ++i) above[i] = 0;
            current[r.x0] = current[r.x1 + 2] = 0;
            for (int j = r.y0; j <= r.y1; ++j) {
                float* row = bulge_ + j * CellsX;
                const float* below = j + 1 < CellsY ? row + CellsX : zeros;
                for (int i = r.x0; i <= r.x1; ++i) current[i + 1] = row[i];
                int lo = CellsX, hi = -1;
                for (int i = r.x0; i <= r.x1; ++i) {
                    float v = 0.9983f * 0.25f * (current[i] + current[i + 2] + above[i + 1] + below[i]);
                    if (v < Flat && v > -Flat) {
                        v = 0;
                    } else {
                        if (lo > i) lo = i;
                        hi = i;
                    }
                    row[i] = v;
                }
                memcpy(above + r.x0 + 1, current + r.x0 + 1, (r.x1 - r.x0 + 1) * sizeof(float));
                if (hi >= 0) {
                    lx = lo < lx ? lo : lx, hx = hi > hx ? hi : hx;
                    if (ly > j) ly = j;
                    hy = j;
                }
            }
            box_ = {lx, ly, hx, hy};
        }
        if (touched) {
            const Box c = around(pi, pj, Reach, CellsX, CellsY);
            for (int j = c.y0; j <= c.y1; ++j) {
                for (int i = c.x0; i <= c.x1; ++i) {
                    const float dx = (i + 0.5f) * Cell - penX_, dy = (j + 0.5f) * Cell - penY_;
                    const float dent = -2.2f + 0.018f * (dx * dx + dy * dy);
                    float& h = bulge_[j * CellsX + i];
                    if (h > dent) h = dent;
                }
            }
            include(box_, c);
        }
        if (near && !palm) {
            const Box c = around(ti, tj, Reach, CellsX, CellsY);
            for (int j = c.y0; j <= c.y1; ++j) {
                for (int i = c.x0; i <= c.x1; ++i) {
                    const float dx = (i + 0.5f) * Cell - tipX_, dy = (j + 0.5f) * Cell - tipY_;
                    const float cap = -signed_ - 0.02f * (dx * dx + dy * dy);
                    float& h = bulge_[j * CellsX + i];
                    if (h < cap) h = cap;
                }
            }
            include(box_, c);
        }
        if (capped) {
            for (int j = capBox_.y0; j <= capBox_.y1; ++j) {
                float* row = bulge_ + j * CellsX;
                const int16_t* c = cap_ + j * CellsX;
                for (int i = capBox_.x0; i <= capBox_.x1; ++i)
                    if (c[i] != NoCap && row[i] < c[i] * (1.f / 256)) row[i] = c[i] * (1.f / 256);
            }
            include(box_, capBox_);
        }
    }

    // Skin in contact drags the sheet along, almost without slipping, and
    // the sensor dots under it are pressed.
    Work& k = *work_;
    Box pressed;
    if (capped) {
        memset(k.pressed, 0, sizeof k.pressed);
        const bool dragging = state_ == State::Palm || state_ == State::Linger || state_ == State::Close;
        const float sx = 0.25f * Grip * motionX_ * dt, sy = 0.25f * Grip * motionY_ * dt;
        for (int j = capBox_.y0; j <= capBox_.y1; ++j) {
            const float* row = bulge_ + j * CellsX;
            const int16_t* c = cap_ + j * CellsX;
            for (int i = capBox_.x0; i <= capBox_.x1; ++i) {
                if (c[i] == NoCap || c[i] * (1.f / 256) <= row[i] - 0.3f) continue;
                const int c2 = (j / 2) * CoarseX + i / 2;
                if (dragging) {
                    dragX_[c2] += sx, dragY_[c2] += sy;
                    include(dragBox_, {i / 2, j / 2, i / 2, j / 2});
                }
                // Only skin pushing the sheet out leaves a print: the pads.
                const int by = c[i] - 256;
                if (by <= 0) continue;
                const uint8_t q = uint8_t(by >= 5 * 256 ? 255 : by / 5);
                if (q > k.pressed[c2]) k.pressed[c2] = q;
                include(pressed, {i / 2, j / 2, i / 2, j / 2});
            }
        }
    }
    if (near && !palm && (state_ == State::Track || state_ == State::Linger || state_ == State::Visit)) {
        const Box c = around(ti, tj, Reach, CellsX, CellsY);
        for (int j = c.y0; j <= c.y1; ++j) {
            for (int i = c.x0; i <= c.x1; ++i) {
                const float dx = (i + 0.5f) * Cell - tipX_, dy = (j + 0.5f) * Cell - tipY_;
                const float cap = -signed_ - 0.02f * (dx * dx + dy * dy);
                if (cap > bulge_[j * CellsX + i] - 0.3f) {
                    const int c2 = (j / 2) * CoarseX + i / 2;
                    dragX_[c2] += 0.25f * Grip * motionX_ * dt;
                    dragY_[c2] += 0.25f * Grip * motionY_ * dt;
                    include(dragBox_, {i / 2, j / 2, i / 2, j / 2});
                }
            }
        }
    }
    // The smear spreads by 1/8 to each side per relaxation step, in passes of
    // at most 1/4, and relaxes slowly. Below a hundredth of a pixel it is gone.
    if (!empty(dragBox_)) {
        const float decay = expf(-dt / 1.5f);
        const int passes = (steps + 1) / 2;
        const float side = passes > 0 ? 0.125f * steps / passes : 0, centre = 1 - 2 * side;
        const Box r = grown(dragBox_, passes, CoarseX, CoarseY);
        float line[(CoarseY > CoarseX ? CoarseY : CoarseX) + 2];
        int lx = CoarseX, ly = CoarseY, hx = -1, hy = -1;
        for (float* d : {dragX_, dragY_}) {
            for (int pass = 0; pass < passes; ++pass) {
                line[r.x0] = line[r.x1 + 2] = 0;
                for (int j = r.y0; j <= r.y1; ++j) {
                    float* row = d + j * CoarseX;
                    for (int i = r.x0; i <= r.x1; ++i) line[i + 1] = row[i];
                    for (int i = r.x0; i <= r.x1; ++i) row[i] = centre * line[i + 1] + side * (line[i] + line[i + 2]);
                }
                line[r.y0] = line[r.y1 + 2] = 0;
                for (int i = r.x0; i <= r.x1; ++i) {
                    for (int j = r.y0; j <= r.y1; ++j) line[j + 1] = d[j * CoarseX + i];
                    for (int j = r.y0; j <= r.y1; ++j)
                        d[j * CoarseX + i] = centre * line[j + 1] + side * (line[j] + line[j + 2]);
                }
            }
            for (int j = r.y0; j <= r.y1; ++j) {
                for (int i = r.x0; i <= r.x1; ++i) {
                    float& v = d[j * CoarseX + i];
                    v *= decay;
                    if (v < 0.01f && v > -0.01f) {
                        v = 0;
                    } else {
                        lx = i < lx ? i : lx, hx = i > hx ? i : hx;
                        ly = j < ly ? j : ly, hy = j > hy ? j : hy;
                    }
                }
            }
        }
        dragBox_ = {lx, ly, hx, hy};
    }

    // Where the fingertip presses, the sensor dots remember, like a wet trail.
    // Below 0.07 a dot has no size, so the memory is let go there.
    // The palm leaves a print where it lay, deeper the harder it pressed.
    const float fade = expf(-dt / 2.4f);
    const float pressure = palm ? (empty(pressed) ? 0 : 1)
                                : (signed_ < 0.5f ? 0.35f + 0.65f * clampf(press_ / 7, 0, 1) : 0);
    Box r = memBox_;
    if (pressure > 0)
        include(r, palm ? pressed : around(int(tipX_ / Coarse), int(tipY_ / Coarse), 2, CoarseX, CoarseY));
    int lx = CoarseX, ly = CoarseY, hx = -1, hy = -1;
    for (int j = r.y0; j <= r.y1; ++j) {
        for (int i = r.x0; i <= r.x1; ++i) {
            const int c = j * CoarseX + i;
            float m = memory_[c] * fade;
            const float dx = i * Coarse + 4 - tipX_, dy = j * Coarse + 4 - tipY_;
            if (palm) {
                const float q = pressure > 0 && k.pressed[c] ? 0.35f + 0.65f / 255 * k.pressed[c] : 0;
                if (q > m) m = q;
            } else if (pressure > m && dx * dx + dy * dy < 144) {
                m = pressure;
            }
            if (m > 0.07f) {
                radius_[c] = 1.35f * powf((m - 0.07f) / 0.93f, 0.6f);
                lx = i < lx ? i : lx, hx = i > hx ? i : hx;
                ly = j < ly ? j : ly, hy = j > hy ? j : hy;
            } else {
                m = 0;
                radius_[c] = 0;
            }
            memory_[c] = m;
        }
    }
    memBox_ = {lx, ly, hx, hy};
}

// Where the open hand's skin holds the sheet out: the skin's depth behind its
// nearest point, from the depth maps of the sprites shown, turned with them.
// Only where it would reach the sheet, a little below rest.
void Chase::buildCap() {
    for (int j = capBox_.y0; j <= capBox_.y1; ++j)
        for (int i = capBox_.x0; i <= capBox_.x1; ++i) cap_[j * CellsX + i] = NoCap;
    capBox_ = Box{};
    if (open_ <= 0 || signed_ >= 6) return;
    const Sprite &a = sprites_[spriteA_], &b = sprites_[spriteB_];
    const float w = spriteWeight_;
    const bool useA = a.depth && w < 1, useB = b.depth && w > 0;
    if (!useA && !useB) return;
    constexpr float Lowest = -2.5f;  // mm: below this the sheet never is, so the cap is let go
    const float reach = -signed_ - Lowest;  // the deepest skin that can reach
    // The box from the corners of the sprites' turned frames.
    float lowX = 1e9f, lowY = 1e9f, highX = -1e9f, highY = -1e9f;
    for (const Sprite* p : {&a, &b}) {
        if (!p->depth) continue;
        for (const float cx : {float(-p->left), float(p->width * p->scale - p->left)})
            for (const float cy : {float(-p->up), float(p->height * p->scale - p->up)}) {
                const float X = forward_[0] * cx + forward_[1] * cy, Y = forward_[2] * cx + forward_[3] * cy;
                lowX = minf(lowX, X), highX = maxf(highX, X), lowY = minf(lowY, Y), highY = maxf(highY, Y);
            }
    }
    const int i0 = clampi(floori((tipX_ + lowX) / Cell), 0, CellsX - 1), i1 = clampi(floori((tipX_ + highX) / Cell), 0, CellsX - 1);
    const int j0 = clampi(floori((tipY_ + lowY) / Cell), 0, CellsY - 1), j1 = clampi(floori((tipY_ + highY) / Cell), 0, CellsY - 1);
    const float inv = 1.f / depthCell_;
    const float wa = useB ? 1 - w : 1, wb = useA ? w : 1;
    // Map cells per sheet cell, stepping along a row.
    const float du = inverse_[0] * Cell * inv, dv = inverse_[2] * Cell * inv;
    int lx = CellsX, ly = CellsY, hx = -1, hy = -1;
    for (int j = j0; j <= j1; ++j) {
        const float ry = (j + 0.5f) * Cell - tipY_, rx = (i0 + 0.5f) * Cell - tipX_;
        const float qx = inverse_[0] * rx + inverse_[1] * ry, qy = inverse_[2] * rx + inverse_[3] * ry;
        float ua = (qx + a.left) * inv - 0.5f, va = (qy + a.up) * inv - 0.5f;
        float ub = (qx + b.left) * inv - 0.5f, vb = (qy + b.up) * inv - 0.5f;
        for (int i = i0; i <= i1; ++i, ua += du, va += dv, ub += du, vb += dv) {
            float depth = 0;
            if (useA) depth += wa * depthAt(a.depth, a.depthWidth, a.depthHeight, ua, va);
            if (useB) depth += wb * depthAt(b.depth, b.depthWidth, b.depthHeight, ub, vb);
            if (depth >= reach) continue;
            cap_[j * CellsX + i] = int16_t(lrintf((-signed_ - depth) * 256));
            lx = i < lx ? i : lx, hx = i > hx ? i : hx;
            ly = j < ly ? j : ly, hy = j > hy ? j : hy;
        }
    }
    capBox_ = {lx, ly, hx, hy};
}

// ------------------------------------------------------------------ picture

void Chase::prepare() {
    TIMED(prepare);
    COUNT(prepares, 1);
    Work& k = *work_;
    memset(k.cellFlag, 0, sizeof k.cellFlag);
    memset(k.cellSig, 0, sizeof k.cellSig);

    // Light on the sheet, from the slopes of the bulge smoothed over 3 x 3
    // cells, where it is not flat. Light too faint to change a level is left
    // out, so that tiles under it stay on the quick path.
#ifdef CHASE_PROFILE
    Timed lightTimer(profile.light);
#endif
    memset(facing_, 0, Cells * sizeof(int16_t));
    memset(glint_, 0, Cells * sizeof(int16_t));
    static const float S[3] = {0.21f, 0.58f, 0.21f};
    static const float D[5] = {-0.105f, -0.29f, 0.f, 0.29f, 0.105f};
    const Box lit = grown(box_, 2, CellsX, CellsY);
    for (int j = lit.y0; j <= lit.y1; ++j) {
        const float* row = bulge_ + j * CellsX;
        const float* up = bulge_ + (j > 0 ? j - 1 : j) * CellsX;
        const float* down = bulge_ + (j + 1 < CellsY ? j + 1 : j) * CellsX;
        for (int i = lit.x0; i <= lit.x1; ++i) {
            const int c = j * CellsX + i;
            const int l = i > 0 ? i - 1 : i, r = i + 1 < CellsX ? i + 1 : i;
            // Slopes this small light it by less than half the floor below.
            if (fabsf(row[r] - row[l]) + fabsf(down[i] - up[i]) < 0.02f * CellMm) continue;
            float hx = 0, hy = 0;
            for (int a = -1; a <= 1; ++a) {
                const float* line = bulge_ + clampi(j + a, 0, CellsY - 1) * CellsX;
                float s = 0;
                for (int b = -2; b <= 2; ++b) s += D[b + 2] * line[clampi(i + b, 0, CellsX - 1)];
                hx += S[a + 1] * s;
            }
            for (int b = -1; b <= 1; ++b) {
                const int ci = clampi(i + b, 0, CellsX - 1);
                float s = 0;
                for (int a = -2; a <= 2; ++a) s += D[a + 2] * bulge_[clampi(j + a, 0, CellsY - 1) * CellsX + ci];
                hy += S[b + 1] * s;
            }
            hx *= 1 / CellMm, hy *= 1 / CellMm;
            const float n = 1 / sqrtf(hx * hx + hy * hy + 1);
            const float nx = -hx * n, ny = hy * n, nz = n;
            float facing = lightX * nx + lightY * ny + lightZ * nz - lightZ;
            facing = facing > 0.004f ? facing - 0.004f : (facing < -0.004f ? facing + 0.004f : 0);
            float g = halfX * nx + halfY * ny + halfZ * nz;
            g = g > 0 ? g : 0;
            const float g2 = g * g, g5 = g2 * g2 * g, g10 = g5 * g5, g20 = g10 * g10;
            const float glint = g20 * g20 - glintFloor;
            const int f = int(lrintf(clampf(facing, -7.9f, 7.9f) * 4096));
            const int gl = glint > 0 ? int(lrintf(glint * 4096)) : 0;
            if ((f >= FaceFloor || f <= -FaceFloor) || gl >= GlintFloor) {
                facing_[c] = int16_t(f), glint_[c] = int16_t(gl);
                const int cc = (j >> 1) * CoarseX + (i >> 1);
                k.cellFlag[cc] |= Shade;
                k.cellSig[cc] += ((f < 0 ? -f : f) + gl) >> 6;
            }
        }
    }

    // The sheet is gathered towards any dent or bulge, and dragged; both
    // saturate. In 8 px cells: the field is smooth. It only shows in the dots.
    for (float* p : {pullX_, pullY_, soft_, invX_, invY_}) memset(p, 0, Coarses * sizeof(float));
    Box field = dragBox_;
    if (!empty(box_)) {
        const Box source = {box_.x0 >> 1, box_.y0 >> 1, box_.x1 >> 1, box_.y1 >> 1};
        for (int j = source.y0; j <= source.y1; ++j) {
            for (int i = source.x0; i <= source.x1; ++i) {
                const float* b = bulge_ + 2 * j * CellsX + 2 * i;
                pullX_[j * CoarseX + i] = 0.25f * (fabsf(b[0]) + fabsf(b[1]) + fabsf(b[CellsX]) + fabsf(b[CellsX + 1]));
            }
        }
        // Gaussian, sigma 1.25 cells, radius 4, zero outside: pullY_ holds the rows.
        static float kernel[9];
        if (kernel[4] == 0) {
            float total = 0;
            for (int i = -4; i <= 4; ++i) total += kernel[i + 4] = expf(-0.5f * i * i / (1.25f * 1.25f));
            for (float& w : kernel) w /= total;
        }
        const Box wide = grown(source, 4, CoarseX, CoarseY);
        for (int j = source.y0; j <= source.y1; ++j) {
            for (int i = wide.x0; i <= wide.x1; ++i) {
                float s = 0;
                const int a = i - 4 > source.x0 ? i - 4 : source.x0, b = i + 4 < source.x1 ? i + 4 : source.x1;
                for (int x = a; x <= b; ++x) s += kernel[x - i + 4] * pullX_[j * CoarseX + x];
                pullY_[j * CoarseX + i] = s;
            }
        }
        for (int j = wide.y0; j <= wide.y1; ++j) {
            const int a = j - 4 > source.y0 ? j - 4 : source.y0, b = j + 4 < source.y1 ? j + 4 : source.y1;
            for (int i = wide.x0; i <= wide.x1; ++i) {
                float s = 0;
                for (int y = a; y <= b; ++y) s += kernel[y - j + 4] * pullY_[y * CoarseX + i];
                soft_[j * CoarseX + i] = s;
            }
        }
        memset(pullX_, 0, Coarses * sizeof(float));
        memset(pullY_, 0, Coarses * sizeof(float));
        include(field, grown(wide, 1, CoarseX, CoarseY));
    }
    for (int j = field.y0; j <= field.y1; ++j) {
        const int u = j > 0 ? j - 1 : j, d = j + 1 < CoarseY ? j + 1 : j;
        const float sy = (d - u == 2 ? 0.5f : 1.f) / CoarseMm;
        for (int i = field.x0; i <= field.x1; ++i) {
            const int l = i > 0 ? i - 1 : i, r = i + 1 < CoarseX ? i + 1 : i;
            const int c = j * CoarseX + i;
            const float gx = (soft_[j * CoarseX + r] - soft_[j * CoarseX + l]) * ((r - l == 2 ? 0.5f : 1.f) / CoarseMm);
            const float gy = (soft_[d * CoarseX + i] - soft_[u * CoarseX + i]) * sy;
            const float px = 55 * gx + dragX_[c], py = 55 * gy + dragY_[c];
            const float m = px * px + py * py;
            if (m < 1e-6f) continue;
            const float s = 1 / (1 + sqrtf(m) * (1.f / 14));
            pullX_[c] = px * s;
            pullY_[c] = py * s;
            if (m * s * s > WarpFloor * WarpFloor) k.cellFlag[c] |= Warp;
        }
    }
    // Where the material under each 8 px node came from, so a dot is found by
    // one lookup per pixel: X + u(X) = p, refined once.
    for (int j = field.y0; j <= field.y1; ++j) {
        for (int i = field.x0; i <= field.x1; ++i) {
            const int c = j * CoarseX + i;
            if (pullX_[c] == 0 && pullY_[c] == 0) continue;
            const float x = (i + 0.5f) * Coarse - pullX_[c], y = (j + 0.5f) * Coarse - pullY_[c];
            invX_[c] = sample(pullX_, CoarseX, CoarseY, Coarse, x, y);
            invY_[c] = sample(pullY_, CoarseX, CoarseY, Coarse, x, y);
        }
    }
    // The dots, and the sheet's movement where there are dots to show it.
    for (int j = memBox_.y0; j <= memBox_.y1; ++j) {
        for (int i = memBox_.x0; i <= memBox_.x1; ++i) {
            const int c = j * CoarseX + i;
            if (radius_[c] <= 0) continue;
            k.cellFlag[c] |= Dots;
            k.cellSig[c] += int(6 * radius_[c]) + int(4 * (fabsf(pullX_[c]) + fabsf(pullY_[c])));
        }
    }

    fillShadow();

    // What each tile needs, and a summary of the sheet there.
    // A tile needs the fingertip window if any of it falls inside the window,
    // turned and stretched: its centre within the window's half size plus its
    // own half diagonal, at the most the inverse can enlarge it.
    const bool tip = tipShare_ > 0;
    const float reach = tipHalf_ + 11.4f * 1.3f;
    for (int t = 0; t < Tiles; ++t) {
        const int tx = t % TilesX, ty = t / TilesX;
        uint8_t f = 0;
        const int j0 = 2 * ty > 0 ? 2 * ty - 1 : 0, j1 = 2 * ty + 2 < CoarseY ? 2 * ty + 2 : CoarseY - 1;
        const int i0 = 2 * tx > 0 ? 2 * tx - 1 : 0, i1 = 2 * tx + 2 < CoarseX ? 2 * tx + 2 : CoarseX - 1;
        for (int j = j0; j <= j1; ++j)
            for (int i = i0; i <= i1; ++i) f |= k.cellFlag[j * CoarseX + i];
        if (!(f & Dots)) f &= uint8_t(~Warp);
        if (k.darkAny[t]) f |= Dark;
        if (tip) {
            const float rx = tx * Tile + Tile / 2 - tipX_, ry = ty * Tile + Tile / 2 - tipY_;
            const float qx = inverse_[0] * rx + inverse_[1] * ry, qy = inverse_[2] * rx + inverse_[3] * ry;
            if (fabsf(qx) < reach && fabsf(qy) < reach) f |= TipWindow;
        }
        flags_[t] = f;
        const int c = 2 * ty * CoarseX + 2 * tx;
        k.memSig[t] = k.cellSig[c] + k.cellSig[c + 1] + k.cellSig[c + CoarseX] + k.cellSig[c + CoarseX + 1];
    }
}

// The hand's shadow at half resolution: the two sprites chosen, blended,
// turned and stretched about the anchor, read in place from flash. Also notes,
// per tile, whether there is shadow and how far it is from what was last sent.
void Chase::fillShadow() {
    TIMED(shadow);
    Work& k = *work_;
    const Sprite &a = sprites_[spriteA_], &b = sprites_[spriteB_];
    const int wq = clampi(int(spriteWeight_ * 256 + 0.5f), 0, 256);
    const bool useA = wq < 256, useB = wq > 0;
    // The fingertip windows, blended once. Where only one sprite has a
    // window, it replaces that sprite's share of the shadow.
    const bool tipA = useA && a.tip, tipB = useB && b.tip;
    if ((tipA || tipB) && (spriteA_ != tipA_ || spriteB_ != tipB_ || wq != tipWeight_)) {
        const int n = 4 * tipHalf_ * tipHalf_;
        if (tipA && tipB) {
            for (int i = 0; i < n; ++i) tipBlend_[i] = uint8_t((a.tip[i] * (256 - wq) + b.tip[i] * wq + 128) >> 8);
        } else {
            memcpy(tipBlend_, tipA ? a.tip : b.tip, n);
        }
        tipA_ = spriteA_, tipB_ = spriteB_, tipWeight_ = wq;
    }
    tipShare_ = tipA && tipB ? 1 : (tipA ? 1 - wq / 256.f : (tipB ? wq / 256.f : 0));

    const int old[4] = {darkBox_[0], darkBox_[1], darkBox_[2], darkBox_[3]};
    for (int y = old[1]; y <= old[3]; ++y) memset(dark_ + y * HalfX + old[0], 0, old[2] - old[0] + 1);
    // The corners of the turned sprites give their box on the screen.
    float lowX = 1e9f, lowY = 1e9f, highX = -1e9f, highY = -1e9f;
    for (const Sprite* p : {&a, &b}) {
        if (p == &a ? !useA : !useB) continue;
        for (const float cx : {float(-p->left), float(p->width * p->scale - p->left)})
            for (const float cy : {float(-p->up), float(p->height * p->scale - p->up)}) {
                const float X = forward_[0] * cx + forward_[1] * cy, Y = forward_[2] * cx + forward_[3] * cy;
                lowX = minf(lowX, X), highX = maxf(highX, X), lowY = minf(lowY, Y), highY = maxf(highY, Y);
            }
    }
    const bool onScreen = tipX_ + highX > 0 && tipY_ + highY > 0 && tipX_ + lowX < Width && tipY_ + lowY < Height;
    if (onScreen) {
        const int x0 = clampi(floori((tipX_ + lowX) / 2) - 1, 0, HalfX - 1);
        const int y0 = clampi(floori((tipY_ + lowY) / 2) - 1, 0, HalfY - 1);
        const int x1 = clampi(floori((tipX_ + highX) / 2) + 2, 0, HalfX - 1);
        const int y1 = clampi(floori((tipY_ + highY) / 2) + 2, 0, HalfY - 1);
        darkBox_[0] = x0, darkBox_[1] = y0, darkBox_[2] = x1, darkBox_[3] = y1;
        // Fixed point, stepping along each row: image pixels of each sprite
        // from its corner, its centres at half a pixel.
        struct Walk {
            int32_t U, V, du, dv;
        };
        auto walk = [&](const Sprite& p, float rx, float ry) {
            const float inv = 1.f / p.scale;
            const float u = (inverse_[0] * rx + inverse_[1] * ry + p.left) * inv - 0.5f;
            const float v = (inverse_[2] * rx + inverse_[3] * ry + p.up) * inv - 0.5f;
            return Walk{int32_t(floorf(u * 65536)), int32_t(floorf(v * 65536)), int32_t(2 * inverse_[0] * inv * 65536),
                        int32_t(2 * inverse_[2] * inv * 65536)};
        };
        const int ka = 256 - wq, kb = wq;
        for (int j = y0; j <= y1; ++j) {
            const float ry = 2 * j + 1 - tipY_, rx = 2 * x0 + 1 - tipX_;
            uint8_t* o = dark_ + j * HalfX;
            Walk A = walk(a, rx, ry), B = walk(b, rx, ry);
            if (useA && useB) {
                for (int i = x0; i <= x1; ++i, A.U += A.du, A.V += A.dv, B.U += B.du, B.V += B.dv) {
                    const int d = ka * tap(a.image, a.width, a.height, A.U, A.V) + kb * tap(b.image, b.width, b.height, B.U, B.V);
                    o[i] = uint8_t((d + 32768) >> 16);
                }
            } else {
                const Sprite& p = useA ? a : b;
                Walk& P = useA ? A : B;
                for (int i = x0; i <= x1; ++i, P.U += P.du, P.V += P.dv)
                    o[i] = uint8_t((tap(p.image, p.width, p.height, P.U, P.V) + 128) >> 8);
            }
        }
    } else {
        darkBox_[0] = darkBox_[1] = 0, darkBox_[2] = darkBox_[3] = -1;
    }

    // Tiles over what changed: this box and last frame's. Elsewhere nothing
    // moved, and what was noted before still holds.
    memset(k.darkAny, 0, sizeof k.darkAny);
    int ux0 = old[0], uy0 = old[1], ux1 = old[2], uy1 = old[3];
    if (darkBox_[2] >= darkBox_[0]) {
        if (ux1 < ux0) ux0 = darkBox_[0], uy0 = darkBox_[1], ux1 = darkBox_[2], uy1 = darkBox_[3];
        ux0 = ux0 < darkBox_[0] ? ux0 : darkBox_[0], uy0 = uy0 < darkBox_[1] ? uy0 : darkBox_[1];
        ux1 = ux1 > darkBox_[2] ? ux1 : darkBox_[2], uy1 = uy1 > darkBox_[3] ? uy1 : darkBox_[3];
    }
    if (ux1 < ux0) return;
    for (int ty = clampi((uy0 - 1) >> 3, 0, TilesY - 1); ty <= clampi((uy1 + 1) >> 3, 0, TilesY - 1); ++ty) {
        for (int tx = clampi((ux0 - 1) >> 3, 0, TilesX - 1); tx <= clampi((ux1 + 1) >> 3, 0, TilesX - 1); ++tx) {
            const int t = ty * TilesX + tx;
            bool any = false;
            for (int j = clampi(8 * ty - 1, 0, HalfY - 1); j <= clampi(8 * ty + 8, 0, HalfY - 1) && !any; ++j)
                for (int i = clampi(8 * tx - 1, 0, HalfX - 1); i <= clampi(8 * tx + 8, 0, HalfX - 1); ++i)
                    if (dark_[j * HalfX + i]) {
                        any = true;
                        break;
                    }
            int err = 0;
            for (int j = 8 * ty; j < 8 * ty + 8; ++j) {
                const uint8_t* d = dark_ + j * HalfX + 8 * tx;
                const uint8_t* e = darkShown_ + j * HalfX + 8 * tx;
                for (int i = 0; i < 8; ++i) {
                    const int diff = abs(int(d[i]) - int(e[i]));
                    if (diff > err) err = diff;
                }
            }
            k.darkAny[t] = any;
            k.darkErr[t] = uint8_t(err);
        }
    }
}

void Chase::composeTile(int t, uint8_t* out, bool shadowOnly) const {
    Work& k = *work_;
    const int tx = t % TilesX, ty = t / TilesX, x0 = tx * Tile, y0 = ty * Tile;
    const uint8_t f = shadowOnly ? uint8_t(flags_[t] & Dark) : flags_[t];
    // The shadow is upsampled from half resolution with fixed weights.
    int i0[Tile], i1[Tile], w0[Tile], w1[Tile];
    for (int px = 0; px < Tile; ++px) {
        const int x = x0 + px;
        if (x & 1) i0[px] = x >> 1, i1[px] = (x >> 1) + 1, w0[px] = 3, w1[px] = 1;
        else i0[px] = (x >> 1) - 1, i1[px] = x >> 1, w0[px] = 1, w1[px] = 3;
        i0[px] = clampi(i0[px], 0, HalfX - 1), i1[px] = clampi(i1[px], 0, HalfX - 1);
    }

    if (!(f & (Shade | Dots | TipWindow))) {
        // Only the hand's shadow over clear glass: a table per pixel.
        if (!(f & Dark)) {
            memset(out, k.darkLevel[0], Tile * Tile);
            return;
        }
        for (int py = 0; py < Tile; ++py) {
            const int y = y0 + py;
            const int v0 = (y & 1) ? 3 : 1, v1 = 4 - v0;
            const uint8_t* d0 = dark_ + clampi((y & 1) ? y >> 1 : (y >> 1) - 1, 0, HalfY - 1) * HalfX;
            const uint8_t* d1 = dark_ + clampi((y & 1) ? (y >> 1) + 1 : y >> 1, 0, HalfY - 1) * HalfX;
            uint8_t* o = out + py * Tile;
            for (int px = 0; px < Tile; ++px)
                o[px] = k.darkLevel[(v0 * (w0[px] * d0[i0[px]] + w1[px] * d0[i1[px]]) +
                                     v1 * (w0[px] * d1[i0[px]] + w1[px] * d1[i1[px]]) + 8) >> 4];
        }
        return;
    }

    float *facing = k.facing, *glint = k.glint, *ux = k.ux, *uy = k.uy;
    if (f & Shade) {
        lerpGrid(facing_, CellsX, CellsY, Cell, 1.f / 4096, tx, ty, facing);
        lerpGrid(glint_, CellsX, CellsY, Cell, 1.f / 4096, tx, ty, glint);
    }
    if (f & Warp) {
        lerpGrid(invX_, CoarseX, CoarseY, Coarse, 1.f, tx, ty, ux);
        lerpGrid(invY_, CoarseX, CoarseY, Coarse, 1.f, tx, ty, uy);
    }
    const float base = float(tipHalf_);
    const int size = 2 * tipHalf_;
    // Dots are ink: it reflects room light, so it is dimmer where the pane is brighter.
    const float* ink = k.inkNode + ty * (TilesX + 1) + tx;
    const float inkStep = 1.f / Tile;
    for (int py = 0; py < Tile; ++py) {
        const int y = y0 + py;
        const float yc = y + 0.5f;
        const int v0 = (y & 1) ? 3 : 1, v1 = 4 - v0;
        const uint8_t* d0 = dark_ + clampi((y & 1) ? y >> 1 : (y >> 1) - 1, 0, HalfY - 1) * HalfX;
        const uint8_t* d1 = dark_ + clampi((y & 1) ? (y >> 1) + 1 : y >> 1, 0, HalfY - 1) * HalfX;
        const float fy = (py + 0.5f) * inkStep;
        const float inkL = ink[0] + (ink[TilesX + 1] - ink[0]) * fy;
        const float inkR = ink[1] + (ink[TilesX + 2] - ink[1]) * fy;
        const float bezelY = k.bezelY[y];
        // The fingertip window along this row: q = inverse (pixel - tip).
        float qx = 0, qy = 0;
        if (f & TipWindow) {
            const float rx = x0 + 0.5f - tipX_, ry = yc - tipY_;
            qx = inverse_[0] * rx + inverse_[1] * ry, qy = inverse_[2] * rx + inverse_[3] * ry;
        }
        for (int px = 0; px < Tile; ++px, qx += inverse_[0], qy += inverse_[2]) {
            const int x = x0 + px, p = py * Tile + px;
            const float xc = x + 0.5f;
            float dark = float((v0 * (w0[px] * d0[i0[px]] + w1[px] * d0[i1[px]]) +
                                v1 * (w0[px] * d1[i0[px]] + w1[px] * d1[i1[px]]) + 8) >> 4);
            if (f & TipWindow) {
                // Near contact the fingertip resolves at full resolution, feathered in.
                const float edge = maxf(fabsf(qx), fabsf(qy));
                const float blend = (base - edge) * 0.125f;
                if (blend > 0) {
                    const float sharp = sampleClamped(tipBlend_, size, qx + base - 0.5f, qy + base - 0.5f);
                    dark += (blend < 1 ? blend : 1) * tipShare_ * (sharp - dark);
                }
            }
            dark *= 1.f / 255;

            // A pressed dot, where the material under this pixel carries one.
            float dot = 0;
            if (f & Dots) {
                const float X = (f & Warp) ? xc - ux[p] : xc, Y = (f & Warp) ? yc - uy[p] : yc;
                const int ix = clampi(floori(X * (1.f / Coarse)), 0, CoarseX - 1);
                const int iy = clampi(floori(Y * (1.f / Coarse)), 0, CoarseY - 1);
                const float r = radius_[iy * CoarseX + ix];
                if (r > 0) {
                    const float dx = X - ix * Coarse - 4, dy = Y - iy * Coarse - 4, reach = r + 0.5f;
                    const float d2 = dx * dx + dy * dy;
                    if (d2 < reach * reach) dot = clampf(reach - sqrtf(d2), 0, 1);
                }
            }
            const float alpha = 0.85f * dot;
            const float level = inkL + (inkR - inkL) * (px + 0.5f) * inkStep;
            float shade = 1, sheen = 0;
            if (f & Shade) {
                const float bezel = minf(k.bezelX[x], bezelY);
                shade += 0.7f * bezel * facing[p];
                sheen = level * (45.f / InkLight) * bezel * glint[p];
            }
            const float lit = (1 - dark) * shade;
            const float value = Unity * lit * (1 - alpha * (1 - InkPass)) + alpha * level + sheen;
            out[p] = k.quantized[clampi(int(value * 2), 0, 1023)];
        }
    }
}

// The screen now shows this tile as composed, or near enough. Composed as
// shadow only, it shows none of the sheet, and stays behind by all of it.
void Chase::commit(int t, const uint8_t* pixels, bool send, bool shadowOnly, Push push, void* context) {
    Work& k = *work_;
    const int tx = t % TilesX, ty = t / TilesX, x0 = tx * Tile, y0 = ty * Tile;
    if (send) {
        for (int py = 0; py < Tile; ++py) memcpy(shown_ + (y0 + py) * Width + x0, pixels + py * Tile, Tile);
        push(x0, y0, Tile, Tile, context);
    }
    for (int j = 8 * ty; j < 8 * ty + 8; ++j) memcpy(darkShown_ + j * HalfX + 8 * tx, dark_ + j * HalfX + 8 * tx, 8);
    k.darkErr[t] = 0;
    k.memShown[t] = shadowOnly ? 0 : k.memSig[t];
}

Stats Chase::draw(Push push, void* context) {
    Stats stats;
    if (!bulge_) return stats;
    prepare();
    Work& k = *work_;
    uint8_t* tile = k.tile;
    auto compose = [&](int t, int& worst, bool shadowOnly) {
        const bool quick = shadowOnly || !(flags_[t] & (Shade | Dots | TipWindow));
#ifdef CHASE_PROFILE
        {
            Timed timed(quick ? profile.fast : profile.full);
            composeTile(t, tile, shadowOnly);
        }
        ++(quick ? profile.fasts : profile.fulls);
#else
        composeTile(t, tile, shadowOnly);
#endif
        ++stats.composed;
        if (quick) ++stats.fast;
        const int x0 = (t % TilesX) * Tile, y0 = (t / TilesX) * Tile;
        worst = 0;
        for (int py = 0; py < Tile; ++py) {
            const uint8_t* s = shown_ + (y0 + py) * Width + x0;
            for (int px = 0; px < Tile; ++px) {
                const int e = abs(int(tile[py * Tile + px]) - int(s[px]));
                if (e > worst) worst = e;
            }
        }
    };

    // Tiles near the pen and the fingertip go first, nearest first, whenever
    // anything in them changed: this is where the eye is.
    int nearCount = 0;
    for (int t = 0; t < Tiles; ++t) {
        const float cx = (t % TilesX) * Tile + Tile / 2, cy = (t / TilesX) * Tile + Tile / 2;
        float d = sqrtf((cx - tipX_) * (cx - tipX_) + (cy - tipY_) * (cy - tipY_));
        if (raw_) d = minf(d, sqrtf((cx - penX_) * (cx - penX_) + (cy - penY_) * (cy - penY_)));
        k.distance[t] = d;
        k.isNear[t] = d < Near;
        if (k.isNear[t]) {
            int i = nearCount++;
            while (i > 0 && k.distance[k.order[i - 1]] > d) {
                k.order[i] = k.order[i - 1];
                --i;
            }
            k.order[i] = uint16_t(t);
        }
    }
    for (int n = 0; n < nearCount; ++n) {
        const int t = k.order[n];
        if (!k.darkErr[t] && k.memSig[t] == k.memShown[t]) continue;
        int worst;
        compose(t, worst, false);
        commit(t, tile, worst > 2, false, push, context);
        if (worst > 2) ++stats.sent;
    }

    // The rest by how much they have changed, about in levels. Only those
    // that will be sent are composed.
    int count = 0;
    for (int t = 0; t < Tiles; ++t) {
        if (k.isNear[t]) continue;
        const int change = k.darkErr[t] / 2 + abs(k.memSig[t] - k.memShown[t]);
        if (change >= 2) {
            k.candidates[count] = uint16_t(t);
            k.totals[count++] = change;
        }
    }
    // pace() only trims the tiles a little behind, which differ from their
    // neighbours too little to show as blocks. Tiles badly behind always go,
    // up to a ceiling; past the budget, a tile whose shadow is badly behind
    // gets its shadow alone, which is quick and is what would show as a
    // block. The sheet over it follows when there is time.
    const int budget = int(budget_);
    int extra = 0;
    bound_ = false;
    while (count > 0) {
        int best = 0;
        for (int i = 1; i < count; ++i)
            if (k.totals[i] > k.totals[best]) best = i;
        if (extra >= budget && (k.totals[best] < BehindFloor || extra >= Ceiling)) {
            bound_ = true;
            break;
        }
        const int t = k.candidates[best];
        k.candidates[best] = k.candidates[--count];
        k.totals[best] = k.totals[count];
        const bool shadowOnly = extra >= budget && k.darkErr[t] / 2 >= BehindFloor && (flags_[t] & (Shade | Dots));
        int worst;
        compose(t, worst, shadowOnly);
        commit(t, tile, worst > 2, shadowOnly, push, context);
        if (worst > 2) ++stats.sent, ++extra;
    }
    // Tiles only a level or so behind are left above. Over a wide, smooth
    // fog that still shows, as faint steps, so while there is time a few of
    // them a frame are brought up to date, in turn.
    if (!bound_) {
        int done = 0;
        for (int n = 0; n < Tiles && done < Sweep; ++n) {
            const int t = sweep_;
            sweep_ = sweep_ + 1 < Tiles ? sweep_ + 1 : 0;
            if (k.isNear[t] || (!k.darkErr[t] && k.memSig[t] == k.memShown[t])) continue;
            int worst;
            compose(t, worst, false);
            commit(t, tile, worst > 2, false, push, context);
            if (worst > 2) ++stats.sent;
            ++done;
        }
    }
    return stats;
}

void Chase::pace(float frameMs) {
    if (frameMs > TargetMs)
        budget_ = maxf(LeastBudget, budget_ * 0.8f);
    else if (bound_ && frameMs < 0.8f * TargetMs)
        budget_ = minf(Budget, budget_ + 3);
}

void Chase::drawAll(Push push, void* context) {
    if (!bulge_) return;
    prepare();
    Work& k = *work_;
    for (int t = 0; t < Tiles; ++t) {
        composeTile(t, k.tile, false);
        const int x0 = (t % TilesX) * Tile, y0 = (t / TilesX) * Tile;
        for (int py = 0; py < Tile; ++py) memcpy(shown_ + (y0 + py) * Width + x0, k.tile + py * Tile, Tile);
        k.darkErr[t] = 0;
        k.memShown[t] = k.memSig[t];
    }
    memcpy(darkShown_, dark_, HalfX * HalfY);
    push(0, 0, Width, Height, context);
}

}  // namespace chase
