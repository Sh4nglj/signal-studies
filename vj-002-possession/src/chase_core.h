#pragma once

#include <stddef.h>
#include <stdint.h>

// Knock's touch mode. Behind the membrane, the hand notices the pen, comes
// out of the dark hesitantly, then follows it and presses back from inside.
// Held still on one spot for five seconds, it opens, lays its palm flat on
// the glass and rubs against it. When the pen leaves, it waits, then
// withdraws. Left alone, it comes up now and then to remind you it is there.
// tools/chase.py renders its sprites.
// Nothing here touches the board, so it also builds on a desktop.
namespace chase {

constexpr int Width = 240, Height = 320;
constexpr int Tile = 16, TilesX = Width / Tile, TilesY = Height / Tile, Tiles = TilesX * TilesY;

// Called with a rectangle of shown[] to send to the panel.
using Push = void (*)(int x, int y, int w, int h, void* context);

struct Stats {
    int composed = 0;  // tiles composed this frame
    int fast = 0;      // of which only shadow over the resting grid
    int sent = 0;      // tiles sent
};

enum class State : uint8_t { Idle, Approach, Track, Linger, Retreat, Visit, Open, Palm, Close };
constexpr int StateCount = 9;

#ifdef CHASE_PROFILE
// Desktop only: time spent in each part, in seconds, and how often.
struct Profile {
    double membrane = 0, prepare = 0, full = 0, fast = 0, shadow = 0, light = 0;
    long steps = 0, prepares = 0, fulls = 0, fasts = 0, cells = 0;
};
extern Profile profile;
#endif

struct Key {
    float t, x, y, gap;
};

// Cells x0..x1, y0..y1; empty while x1 < x0.
struct Box {
    int x0 = 0, y0 = 0, x1 = -1, y1 = -1;
    Box() = default;
    Box(int left, int top, int right, int bottom) : x0(left), y0(top), x1(right), y1(bottom) {}
};

class Chase {
public:
    // hand is assets/hand.bin. shown is the caller's copy of the screen, one
    // level per pixel, which Chase keeps up to date. Returns false if the
    // sprites are malformed or memory runs out.
    bool begin(const uint8_t* hand, size_t size, uint8_t* shown);
    void end();
    // dt in seconds; x, y in pixels while the screen is pressed.
    void update(float dt, bool pressed, float x, float y);
    // Composes the tiles that changed and pushes those worth sending: the
    // ones near the pen or the fingertip first, then the most changed.
    Stats draw(Push push, void* context);
    // Composes and pushes the whole screen.
    void drawAll(Push push, void* context);
    // How long the last frame took, update to update, in ms. Past the target
    // draw sends fewer tiles away from the fingertip; while frames are quick
    // and it had more to send, it allows more again.
    void pace(float frameMs);
    int budget() const { return int(budget_); }
    State state() const { return state_; }
    static const char* name(State state);
    // Varies where and how it visits when left alone.
    void seed(uint32_t value) { rng_ = value ? value : 1; }

private:
    // Sets of sprites: the knocking hand by its gap, the hand unfolding by
    // its openness, the flat palm by its gap.
    enum { Finger, Opening, Flat, Sets };
    struct Sprite {
        float key;             // gap in mm, or openness
        int set, scale, width, height;
        int left, up;          // the anchor in the image, at 1x
        const uint8_t* image;
        const uint8_t* tip;    // nullptr if none
        const uint8_t* depth;  // skin depth per cell, 1/4 mm; nullptr if none
        int depthWidth, depthHeight;
        float palmX, palmY;    // where the palm centre shows from the anchor, at 1x
    };
    struct Work;

    void begin(State next);
    void beginVisit();
    void cling(float dt, bool tracking);
    void nuzzle(float dt, bool touched);
    void body(float dt);
    void pick(int set, float value, int& index, float& weight) const;
    void palmFrom(float openness, float& x, float& y) const;
    void choose();
    void membrane(float dt, bool touched);
    void buildCap();
    void prepare();
    void fillShadow();
    void composeTile(int tile, uint8_t* out, bool shadowOnly) const;
    void commit(int tile, const uint8_t* pixels, bool send, bool shadowOnly, Push push, void* context);
    float random();

    // Sprites
    Sprite sprites_[40];
    int spriteCount_ = 0, tipHalf_ = 0, depthCell_ = 8;
    int setStart_[Sets] = {}, setCount_[Sets] = {};
    int spriteA_ = 0, spriteB_ = 1;           // shown: A and B, weight w on B
    float spriteWeight_ = 0;
    int tipA_ = -1, tipB_ = -1, tipWeight_ = -1;  // what tipBlend_ holds
    float tipShare_ = 0;                      // how much of the dark tipBlend_ replaces

    // Behaviour
    State state_ = State::Idle, previous_ = State::Idle;
    float clock_ = 0, since_ = 0;
    float tipX_ = 0, tipY_ = 0, velX_ = 0, velY_ = 0;
    float gap_ = 0, press_ = 0, still_ = 0, signed_ = 0;
    bool havePen_ = false, raw_ = false, stuck_ = false;
    float penX_ = 0, penY_ = 0, penVX_ = 0, penVY_ = 0, missing_ = 1;
    float anchorX_ = 0, anchorY_ = 0;
    Key script_[12];
    int keys_ = 0;
    float idleFor_ = 0, nextVisit_ = 10;
    float breathGain_ = 0;
    // The palm: how far the hand has opened, 0 knocking to 1 flat; while it
    // leaves as a palm, how far it has turned back into the knocking hand.
    float open_ = 0, fade_ = 0;
    float penStill_ = 0, restX_ = 0, restY_ = 0;  // how long the pen has rested, and where
    float baseX_ = 0, baseY_ = 0;                 // where the palm rests, under its rubbing
    float rubClock_ = 0, rubGain_ = 0, rubAngle_ = 0;
    float gapFrom_ = 0, pressFrom_ = 0, openFrom_ = 0;
    float armAngle_ = 1.6f;                       // the forearm's direction from the palm
    float relaxDue_ = 0;  // membrane time not yet simulated, in s
    float budget_ = 60;    // tiles a frame away from the fingertip
    bool bound_ = false;   // the last draw stopped at the budget
    int sweep_ = 0;        // the next tile to look at for being a little behind
    uint32_t rng_ = 0x9E3779B9u;

    // The hand as a body: its wrist lags behind the fingertip on a spring, and
    // the sprite is turned and stretched about the fingertip to match.
    float lastTipX_ = 0, lastTipY_ = 0, motionX_ = 0, motionY_ = 0;
    float wristX_ = 0, wristY_ = 0, wristVX_ = 0, wristVY_ = 0;
    float restAngle_ = 0, restLength_ = 1;
    float forward_[4] = {1, 0, 0, 1};  // sprite to screen, about the fingertip
    float inverse_[4] = {1, 0, 0, 1};

    // Membrane in 4 px cells; its pull, drag and pressure memory in 8 px cells.
    // Outside its box each field is zero.
    float* bulge_ = nullptr;     // mm towards the viewer
    int16_t* facing_ = nullptr;  // light on the slopes, 1/4096
    int16_t* glint_ = nullptr;   // sheen, 1/4096
    float* pullX_ = nullptr;     // px the sheet has moved
    float* pullY_ = nullptr;
    float* soft_ = nullptr;      // smoothed depth of the dents and bulges
    float* dragX_ = nullptr;
    float* dragY_ = nullptr;
    float* memory_ = nullptr;
    float* radius_ = nullptr;    // dot radius in px
    float* invX_ = nullptr;      // px back to the material under each node, for the dots
    float* invY_ = nullptr;
    int16_t* cap_ = nullptr;     // where the open hand's skin holds the sheet out, mm / 256
    Box box_;                    // 4 px cells where the sheet is not flat
    Box capBox_;                 // 4 px cells cap_ holds
    Box dragBox_, memBox_;       // 8 px cells with any smear, any pressed dot

    // The hand's shadow at half resolution, 0..255, as now and as last sent.
    uint8_t* dark_ = nullptr;
    uint8_t* darkShown_ = nullptr;
    uint8_t* tipBlend_ = nullptr; // the two sprites' full-resolution fingertip windows, blended
    int darkBox_[4] = {0, 0, -1, -1};  // half-res cells filled: x0, y0, x1, y1

    Work* work_ = nullptr;       // tables and scratch
    uint8_t* shown_ = nullptr;
    uint8_t flags_[Tiles];
};

}  // namespace chase
