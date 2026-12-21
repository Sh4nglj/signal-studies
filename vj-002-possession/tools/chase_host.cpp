// Runs the board's touch mode on a desktop with a scripted pen, on the board's
// own clock (each part timed here and scaled to the ESP32), and films the
// screen at 25 fps.
//   chase_host assets/hand.bin frames.raw [seconds] [idle] [check] [log] [serial] [xN]
// With idle the pen never touches, to watch it visit on its own. With check a
// second copy redraws every tile every frame, and the budgeted screen is
// measured against it: how far behind the tile scheduler leaves the picture.
// xN makes the computing N times dearer than the estimate; sending stays as
// it is, bound by the 20 MHz pixel clock. The board sends on its other core
// while it composes, so a frame takes as long as the slower of the two;
// serial models the older board code, which sent and composed in turn.
// tools/chase.py --host frames.raw out.gif turns the frames into a GIF.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <algorithm>
#include <vector>

// Built as one unit with the board's code, timed.
#define CHASE_PROFILE
#include "../src/chase_core.cpp"

namespace {
float smooth(float t) {
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    return t * t * (3 - 2 * t);
}

// Same session as scripted_pen in tools/chase.py.
bool pen(float t, float& x, float& y) {
    struct P { float t, x, y; };
    // Hold while it comes; drag slow, then fast; hold until it opens and
    // rubs; drift a little, then pull away fast; lift. Touch and lift while
    // it is still coming. Hold again until it opens, lift, and call the palm
    // back as it leaves.
    static const P path[] = {{1.5f, 150, 112}, {6.0f, 150, 112}, {7.3f, 96, 170}, {7.8f, 178, 232}, {18.0f, 178, 232},
                             {19.5f, 188, 214}, {19.8f, 110, 120}, {23.0f, 110, 120},
                             {25.0f, 112, 96}, {26.1f, 112, 96},
                             {26.5f, 162, 178}, {28.0f, 162, 178}, {29.2f, 120, 150}, {38.5f, 120, 150},
                             {41.0f, 132, 176}, {44.0f, 132, 176}};
    if (!((1.5f <= t && t < 23.0f) || (25.0f <= t && t < 26.1f) || (26.5f <= t && t < 38.5f) ||
          (41.0f <= t && t < 44.0f)))
        return false;
    for (size_t i = 0; i + 1 < sizeof path / sizeof path[0]; ++i) {
        if (t < path[i + 1].t) {
            const float s = smooth((t - path[i].t) / (path[i + 1].t - path[i].t));
            x = path[i].x + (path[i + 1].x - path[i].x) * s;
            y = path[i].y + (path[i + 1].y - path[i].y) * s;
            return true;
        }
    }
    return false;
}

void ignore(int, int, int, int, void*) {}
}  // namespace

int main(int argc, char** argv) {
    if (argc < 3) return 2;
    FILE* in = fopen(argv[1], "rb");
    if (!in) return 1;
    std::vector<uint8_t> hand;
    for (int c; (c = fgetc(in)) != EOF;) hand.push_back(uint8_t(c));
    fclose(in);
    static uint8_t shown[chase::Width * chase::Height];
    chase::Chase chase;
    if (!chase.begin(hand.data(), hand.size(), shown)) {
        fprintf(stderr, "hand.bin rejected\n");
        return 1;
    }
    chase.drawAll(ignore, nullptr);
    FILE* out = fopen(argv[2], "wb");
    const float seconds = argc > 3 ? float(atof(argv[3])) : 52;
    bool idle = false, check = false, log = false, serial = false;
    float slower = 1;
    for (int i = 4; i < argc; ++i) {
        idle = idle || !strcmp(argv[i], "idle");
        check = check || !strcmp(argv[i], "check");
        log = log || !strcmp(argv[i], "log");
        serial = serial || !strcmp(argv[i], "serial");
        if (argv[i][0] == 'x') slower = float(atof(argv[i] + 1));
    }
    static uint8_t ideal[chase::Width * chase::Height];
    chase::Chase truth;
    if (check) {
        truth.begin(hand.data(), hand.size(), ideal);
        truth.drawAll(ignore, nullptr);
    }
    std::vector<int> worstDiff;
    double staleSum = 0;
    int staleFrames = 0;
    // The board's clock: each part's time here, times how much slower the
    // ESP32 ran it (measured on the board on 2026-12-19, touch mode at
    // 4 fps: 1.73 ms a full tile, 10 ms to prepare, 1.15 ms a membrane step),
    // plus the behaviour and touch reading, and 0.35 ms to send a tile.
    const double membraneX = 68, prepareX = 44, fullX = 126, fastX = 70, otherMs = 1.0, sendMs = 0.35;
    chase::Profile before = chase::profile;
    double clock = 0, shot = 0, dt = 0.03;
    std::vector<double> costs;
    double byState[chase::StateCount] = {};
    struct Part { double membrane = 0, prepare = 0, full = 0, fast = 0, send = 0; long fulls = 0, sent = 0; } parts[chase::StateCount];
    int framesByState[chase::StateCount] = {};
    int frames = 0, composedSum = 0, fastSum = 0, sentSum = 0;
    while (shot < seconds) {
        float x = 0, y = 0;
        const bool pressed = !idle && pen(float(clock), x, y);
        chase.pace(float(dt * 1000));
        const chase::State was = chase.state();
        chase.update(float(dt), pressed, x, y);
        if (log && chase.state() != was) printf("%6.2f s  %s\n", clock, chase::Chase::name(chase.state()));
        const chase::Stats s = chase.draw(ignore, nullptr);
        if (check) {
            const chase::Profile kept = chase::profile;
            truth.update(float(dt), pressed, x, y);
            truth.drawAll(ignore, nullptr);
            chase::profile = kept;
            int worst = 0, stale = 0;
            for (int i = 0; i < chase::Width * chase::Height; ++i) {
                const int d = abs(int(shown[i]) - int(ideal[i]));
                worst = std::max(worst, d);
                stale += d > 8;
            }
            worstDiff.push_back(worst);
            staleSum += stale;
            staleFrames += stale > 0;
        }
        // The screen is filmed while this frame is going out.
        const chase::Profile& now = chase::profile;
        const double computeMs = 1e3 * (membraneX * (now.membrane - before.membrane) +
                                        prepareX * (now.prepare - before.prepare) + fullX * (now.full - before.full) +
                                        fastX * (now.fast - before.fast));
        const double cost = serial ? slower * (otherMs + computeMs) + sendMs * s.sent
                                   : std::max(slower * (otherMs + computeMs), sendMs * s.sent);
        {
            Part& q = parts[int(chase.state())];
            q.membrane += 1e3 * membraneX * (now.membrane - before.membrane);
            q.prepare += 1e3 * prepareX * (now.prepare - before.prepare);
            q.full += 1e3 * fullX * (now.full - before.full);
            q.fast += 1e3 * fastX * (now.fast - before.fast);
            q.send += sendMs * s.sent;
            q.fulls += s.composed - s.fast, q.sent += s.sent;
        }
        while (shot < clock + cost / 1000) {
            fwrite(shown, 1, sizeof shown, out);
            shot += 1 / 25.0;
        }
        before = chase::profile;
        byState[int(chase.state())] += cost;
        framesByState[int(chase.state())] += 1;
        costs.push_back(cost);
        composedSum += s.composed;
        fastSum += s.fast;
        sentSum += s.sent;
        ++frames;
        dt = cost / 1000;
        clock += dt;
    }
    fclose(out);
    std::vector<double> sorted = costs;
    std::sort(sorted.begin(), sorted.end());
    printf("board frames %d: median %.0f ms, 90th %.0f ms, worst %.0f ms; a frame %.0f tiles composed "
           "(%.0f shadow only), %.0f sent\n",
           frames, sorted[sorted.size() / 2], sorted[sorted.size() * 9 / 10], sorted.back(),
           double(composedSum) / frames, double(fastSum) / frames, double(sentSum) / frames);
    printf("fps by state:");
    for (int i = 0; i < chase::StateCount; ++i)
        if (framesByState[i])
            printf(" %s %.1f", chase::Chase::name(chase::State(i)), 1e3 * framesByState[i] / byState[i]);
    printf("\n");
    for (int i = 0; i < chase::StateCount; ++i) {
        if (!framesByState[i]) continue;
        const double n = framesByState[i];
        const Part& q = parts[i];
        printf("  %-8s ms a frame: membrane %.1f, prepare %.1f, full tiles %.1f (%.0f), fast tiles %.1f, send %.1f (%.0f)\n",
               chase::Chase::name(chase::State(i)), q.membrane / n, q.prepare / n, q.full / n, q.fulls / n,
               q.fast / n, q.send / n, q.sent / n);
    }
    if (check) {
        std::sort(worstDiff.begin(), worstDiff.end());
        printf("against a full redraw: worst pixel off by %d (median frame %d, 90th %d, 99th %d); "
               "%.0f pixels a frame off by more than 8, in %d of %d frames\n",
               worstDiff.back(), worstDiff[worstDiff.size() / 2], worstDiff[worstDiff.size() * 9 / 10],
               worstDiff[worstDiff.size() * 99 / 100], staleSum / frames, staleFrames, frames);
        truth.end();
    }
    {
    const chase::Profile& p = chase::profile;
    printf("membrane cells a step %.0f of 4800\n", double(chase::profile.cells) / std::max(1L, chase::profile.steps));
    printf("desktop us a prepare: light %.1f, shadow %.1f\n", 1e6 * chase::profile.light / std::max(1L, chase::profile.prepares),
           1e6 * chase::profile.shadow / std::max(1L, chase::profile.prepares));
    printf("desktop us: membrane step %.2f, prepare %.1f, full tile %.2f, fast tile %.2f "
           "(%ld steps, %ld prepares, %ld full, %ld fast)\n",
           1e6 * p.membrane / std::max(1L, p.steps), 1e6 * p.prepare / std::max(1L, p.prepares),
           1e6 * p.full / std::max(1L, p.fulls), 1e6 * p.fast / std::max(1L, p.fasts), p.steps, p.prepares, p.fulls,
           p.fasts);
    }
    chase.end();
    return 0;
}
