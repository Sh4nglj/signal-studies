#include <Arduino.h>
#include <Preferences.h>
#include <SPI.h>
#include <esp32/rom/miniz.h>

#include <algorithm>
#include <atomic>
#include <initializer_list>

#include "chase_core.h"
#include "touch.h"

extern const uint8_t filmStart[] asm("_binary_assets_film_bin_start");
extern const uint8_t filmEnd[] asm("_binary_assets_film_bin_end");
extern const uint8_t plateStart[] asm("_binary_assets_plate_bin_start");
extern const uint8_t plateEnd[] asm("_binary_assets_plate_bin_end");
extern const uint8_t handStart[] asm("_binary_assets_hand_bin_start");
extern const uint8_t handEnd[] asm("_binary_assets_hand_bin_end");

namespace {
constexpr int Width = 240;
constexpr int Height = 320;
constexpr int RowsPerWrite = 8;
constexpr size_t HeaderSize = 8;

constexpr int TftCs = 15;
constexpr int TftDc = 2;
constexpr int TftClock = 14;
constexpr int TftData = 13;
constexpr int Backlight = 21;
constexpr int BootButton = 0;  // BOOT on the board: switches between the film and the touch mode

// 20 MHz is verified on the AITRIP board. At the original 40 MHz it stayed white.
const SPISettings PixelClock(20000000, MSBFIRST, SPI_MODE0);

SPIClass display(HSPI);
tinfl_decompressor inflater;
// The film decodes each frame here. In the touch mode it holds what is on
// the screen, so the two modes share it.
uint8_t frame[Width * Height];
uint8_t lcdRows[Width * RowsPerWrite * 2];
const uint8_t* filmPayload;
uint16_t frameCount;
uint16_t nextFrame;
uint32_t framePeriodUs;
uint32_t lastFrameUs;
uint16_t shownIndex;   // Frame most recently drawn
uint16_t shownFrames;  // Frames drawn since the film last wrapped

enum class Mode : uint8_t { Film = 0, Chase = 1 };
Mode mode = Mode::Film;

void send(uint8_t command, std::initializer_list<uint8_t> data = {}) {
    digitalWrite(TftDc, LOW);
    display.transfer(command);
    digitalWrite(TftDc, HIGH);
    if (data.size() != 0) {
        display.writeBytes(data.begin(), data.size());
    }
}

void window(int x, int y, int w, int h) {
    const int right = x + w - 1, bottom = y + h - 1;
    send(0x2A, {uint8_t(x >> 8), uint8_t(x), uint8_t(right >> 8), uint8_t(right)});
    send(0x2B, {uint8_t(y >> 8), uint8_t(y), uint8_t(bottom >> 8), uint8_t(bottom)});
    send(0x2C);
}

void initDisplay() {
    pinMode(Backlight, OUTPUT);
    digitalWrite(Backlight, LOW);
    pinMode(TftCs, OUTPUT);
    digitalWrite(TftCs, HIGH);
    pinMode(TftDc, OUTPUT);
    display.begin(TftClock, -1, TftData, TftCs);

    display.beginTransaction(SPISettings(10000000, MSBFIRST, SPI_MODE0));
    digitalWrite(TftCs, LOW);
    send(0x01);  // Software reset
    // Deselect during the reset wait, as in the init verified on the AITRIP board.
    digitalWrite(TftCs, HIGH);
    delay(150);
    digitalWrite(TftCs, LOW);
    send(0x11);  // Sleep out
    delay(120);
    send(0x3A, {0x55});  // RGB565
#if CYD_ST7789
    send(0x36, {0x00});  // Portrait, no panel offset on the full 240 x 320 glass
    send(0x21);          // Display inversion required by this panel
#else
    // AITRIP ESP32-2432S028R, verified on the board: MX (0x40) mirrors the
    // picture and BGR (0x08) swaps red and blue. A stock ILI9341 CYD uses 0x48.
    send(0x36, {0x00});  // Portrait
    send(0x20);          // Display inversion off
#endif
    send(0x13);  // Normal display
    send(0x29);  // Display on
    digitalWrite(TftCs, HIGH);
    display.endTransaction();
}

uint16_t read16(const uint8_t* bytes) {
    return uint16_t(bytes[0]) | uint16_t(bytes[1]) << 8;
}

uint32_t frameOffset(uint16_t index) {
    const uint8_t* bytes = filmStart + HeaderSize + size_t(index) * 4;
    return uint32_t(bytes[0]) | uint32_t(bytes[1]) << 8 |
           uint32_t(bytes[2]) << 16 | uint32_t(bytes[3]) << 24;
}

bool openFilm() {
    if (uintptr_t(plateEnd) - uintptr_t(plateStart) != sizeof(frame)) return false;
    const size_t filmSize = uintptr_t(filmEnd) - uintptr_t(filmStart);
    if (filmSize < HeaderSize || read16(filmStart) != Width || read16(filmStart + 2) != Height) {
        return false;
    }
    const uint16_t fps = read16(filmStart + 4);
    frameCount = read16(filmStart + 6);
    const size_t payloadOffset = HeaderSize + (size_t(frameCount) + 1) * 4;
    if (fps == 0 || frameCount == 0 || payloadOffset >= filmSize ||
        frameOffset(0) != 0 || frameOffset(frameCount) != filmSize - payloadOffset) {
        return false;
    }
    for (uint16_t i = 0; i < frameCount; ++i) {
        if (frameOffset(i) >= frameOffset(i + 1)) {
            return false;
        }
    }
    filmPayload = filmStart + payloadOffset;
    framePeriodUs = 1000000u / fps;
    return true;
}

bool decodeFrame(uint16_t index) {
    const uint32_t offset = frameOffset(index);
    size_t inputLength = frameOffset(index + 1) - offset;
    size_t outputLength = sizeof(frame);
    tinfl_init(&inflater);
    const auto result = tinfl_decompress(&inflater, filmPayload + offset, &inputLength,
                                         frame, frame, &outputLength,
                                         TINFL_FLAG_PARSE_ZLIB_HEADER | TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF);
    if (result != TINFL_STATUS_DONE || outputLength != sizeof(frame)) {
        return false;
    }
    // Undo the median edge predictor, modulo 256, in reading order.
    for (int y = 0; y < Height; ++y) {
        uint8_t* row = frame + y * Width;
        const uint8_t* above = row - Width;
        for (int x = 0; x < Width; ++x) {
            const int left = x > 0 ? row[x - 1] : 0;
            const int up = y > 0 ? above[x] : 0;
            const int corner = (x > 0 && y > 0) ? above[x - 1] : 0;
            const int high = left > up ? left : up;
            const int low = left > up ? up : left;
            const int guess = corner >= high ? low : (corner <= low ? high : left + up - corner);
            row[x] = uint8_t(row[x] + guess);
        }
    }
    return true;
}

uint16_t displayPixel(uint32_t index) {
    // Grain is fixed in screen coordinates, like texture on the glass.
    uint32_t noise = index * 0x9E3779B1u;
    noise ^= noise >> 16;
    noise *= 0x85EBCA6Bu;
    noise ^= noise >> 13;
    // Reuse one static pane. Each frame scales it: 128 leaves the glass as it
    // is, less is shadow and ink, more is sheen on the stretched membrane.
    const int light = min((plateStart[index] * frame[index] + 64) >> 7, 255);
    const int gray = constrain(light + int(noise >> 29) - 3, 0, 255);
    const uint16_t fiveBits = gray >> 3;
    return (fiveBits << 11) | ((gray >> 2) << 5) | fiveBits;
}

// Sends a rectangle of frame[]. The caller holds the bus with the panel selected.
void pushRect(int x, int y, int w, int h, void* = nullptr) {
    window(x, y, w, h);
    const int rows = std::max(1, std::min(h, int(sizeof lcdRows) / (2 * w)));
    for (int top = y; top < y + h; top += rows) {
        const int n = std::min(rows, y + h - top);
        uint8_t* out = lcdRows;
        for (int row = top; row < top + n; ++row) {
            for (int column = x; column < x + w; ++column) {
                const uint16_t color = displayPixel(uint32_t(row) * Width + column);
                *out++ = color >> 8;
                *out++ = color & 255;
            }
        }
        display.writeBytes(lcdRows, out - lcdRows);
    }
}

// In the touch mode the panel is fed from the other core: the tiles composed
// here are queued, and a task on core 0 converts and sends them while the
// next ones are composed. Only that task uses the panel's bus then, and
// lcdRows. A tile changed again before it went out goes out again after.
struct Rect {
    int16_t x, y, w, h;
};
QueueHandle_t sendQueue;
std::atomic<int> sendPending{0};       // queued and not yet sent with the bus let go
std::atomic<uint32_t> sendBusyUs{0};   // time the sender spent sending, for the report

void sender(void*) {
    Rect r;
    for (;;) {
        xQueueReceive(sendQueue, &r, portMAX_DELAY);
        const uint32_t start = micros();
        uint32_t rested = start;
        int sent = 0;
        display.beginTransaction(PixelClock);
        digitalWrite(TftCs, LOW);
        do {
            pushRect(r.x, r.y, r.w, r.h);
            ++sent;
            // Let core 0's idle task run now and then, for its watchdog.
            if (micros() - rested > 200000) {
                vTaskDelay(1);
                rested = micros();
            }
        } while (xQueueReceive(sendQueue, &r, 0) == pdTRUE);
        digitalWrite(TftCs, HIGH);
        display.endTransaction();
        sendBusyUs += micros() - start;
        sendPending -= sent;
    }
}

void queueRect(int x, int y, int w, int h, void* = nullptr) {
    ++sendPending;
    const Rect r = {int16_t(x), int16_t(y), int16_t(w), int16_t(h)};
    xQueueSend(sendQueue, &r, portMAX_DELAY);
}

// Before anything else uses the panel.
void waitSent() {
    while (sendPending > 0) delay(1);
}

void startSender() {
    if (sendQueue) return;
    sendQueue = xQueueCreate(chase::Tiles + 8, sizeof(Rect));
    xTaskCreatePinnedToCore(sender, "send", 4096, nullptr, 1, nullptr, 0);
}

void drawFrame() {
    display.beginTransaction(PixelClock);
    digitalWrite(TftCs, LOW);
    pushRect(0, 0, Width, Height);
    digitalWrite(TftCs, HIGH);
    display.endTransaction();
}

void fill(int x, int y, int w, int h, uint16_t color) {
    for (int i = 0; i < w; ++i) {
        lcdRows[2 * i] = color >> 8;
        lcdRows[2 * i + 1] = color & 255;
    }
    display.beginTransaction(PixelClock);
    digitalWrite(TftCs, LOW);
    window(x, y, w, h);
    for (int j = 0; j < h; ++j) display.writeBytes(lcdRows, 2 * w);
    digitalWrite(TftCs, HIGH);
    display.endTransaction();
}

// ------------------------------------------------------------------- film

void startFilm() {
    mode = Mode::Film;
    if (!filmPayload || !decodeFrame(0)) return;
    drawFrame();
    shownIndex = 0;
    shownFrames = 1;
    nextFrame = 1 % frameCount;
    lastFrameUs = micros();
}

void filmStep() {
    if (!filmPayload) {
        delay(20);
        return;
    }
    const uint32_t elapsed = micros() - lastFrameUs;
    if (elapsed < framePeriodUs) {
        delay(1);
        return;
    }
    const uint32_t periods = elapsed / framePeriodUs;
    lastFrameUs += periods * framePeriodUs;
    const uint16_t index = (nextFrame + periods - 1) % frameCount;
    nextFrame = (index + 1) % frameCount;
    if (index <= shownIndex) {
        // The film wrapped. Report how many of its frames the board kept up with.
        Serial.printf("Knock: drew %u of %u frames last loop\n", unsigned(shownFrames), unsigned(frameCount));
        shownFrames = 0;
    }
    shownIndex = index;
    if (decodeFrame(index)) {
        drawFrame();
        ++shownFrames;
    }
}

// ------------------------------------------------------------------ touch

constexpr int Margin = 24;  // Calibration crosses sit this far inside the corners
constexpr uint16_t White = 0xFFFF, Red = 0xE805;
TouchPanel touch;

// Raw readings at the crosses' columns and rows, as in met-turn, whose
// calibration of the same board is reused when there is one.
constexpr uint16_t CalibrationVersion = 1;
struct Calibration {
    uint16_t version;
    bool swap;
    int16_t left, right, top, bottom;
} calibration;
bool calibrated = false;

void cross(int x, int y, uint16_t color) {
    fill(x - 12, y - 1, 25, 3, color);
    fill(x - 1, y - 12, 3, 25, color);
}

// Median of a steady press, after a few readings to let it settle.
void press(int& a, int& b) {
    constexpr int Settle = 5, Count = 15;
    int as[Count], bs[Count], n = -Settle, misses = 0;
    while (n < Count) {
        delay(5);
        int ra, rb;
        if (!touch.read(ra, rb)) {
            if (++misses > 3) n = -Settle;
            continue;
        }
        misses = 0;
        if (n >= 0) {
            as[n] = ra;
            bs[n] = rb;
        }
        ++n;
    }
    std::sort(as, as + Count);
    std::sort(bs, bs + Count);
    a = as[Count / 2];
    b = bs[Count / 2];
}

void release() {
    for (int idle = 0; idle < 20;) {
        delay(5);
        int a, b;
        idle = touch.read(a, b) ? 0 : idle + 1;
    }
}

bool calibrate() {
    constexpr int Right = Width - 1 - Margin, Bottom = Height - 1 - Margin;
    const int xs[] = {Margin, Right, Right, Margin};
    const int ys[] = {Margin, Margin, Bottom, Bottom};
    int as[4], bs[4];
    fill(0, 0, Width, Height, White);
    digitalWrite(Backlight, HIGH);
    release();
    for (int i = 0; i < 4; ++i) {
        cross(xs[i], ys[i], Red);
        press(as[i], bs[i]);
        cross(xs[i], ys[i], White);
        Serial.printf("Cross %d at (%d, %d): raw %d, %d\n", i + 1, xs[i], ys[i], as[i], bs[i]);
        release();
    }
    // The raw axis that changes more from left to right runs across the screen.
    const int acrossA = as[1] + as[2] - as[0] - as[3];
    const int acrossB = bs[1] + bs[2] - bs[0] - bs[3];
    const bool swap = abs(acrossB) > abs(acrossA);
    const int *h = swap ? bs : as, *v = swap ? as : bs;
    calibration.version = CalibrationVersion;
    calibration.swap = swap;
    calibration.left = (h[0] + h[3]) / 2;
    calibration.right = (h[1] + h[2]) / 2;
    calibration.top = (v[0] + v[1]) / 2;
    calibration.bottom = (v[2] + v[3]) / 2;
    return abs(calibration.right - calibration.left) > 1000 &&
           abs(calibration.bottom - calibration.top) > 1000;
}

bool loadCalibration(const char* space) {
    Preferences store;
    if (!store.begin(space, true)) return false;
    const bool found =
        store.getBytes("touch", &calibration, sizeof calibration) == sizeof calibration &&
        calibration.version == CalibrationVersion;
    store.end();
    return found;
}

void saveCalibration() {
    Preferences store;
    store.begin("knock", false);
    store.putBytes("touch", &calibration, sizeof calibration);
    store.end();
}

void runCalibration() {
    Serial.println("Knock: touch calibration, press the centre of each red cross.");
    while (!calibrate()) Serial.println("Knock: touch calibration failed, starting over.");
    saveCalibration();
    calibrated = true;
    Serial.printf("Knock: touch calibration swap %d, left %d, right %d, top %d, bottom %d\n",
                  calibration.swap, calibration.left, calibration.right, calibration.top, calibration.bottom);
}

// Holding the screen while pressing RST asks for a new calibration.
bool heldAtBoot() {
    int a, b, hits = 0;
    for (int i = 0; i < 10; ++i) {
        hits += touch.read(a, b);
        delay(10);
    }
    return hits >= 8;
}

void locate(int a, int b, float& x, float& y) {
    const int h = calibration.swap ? b : a, v = calibration.swap ? a : b;
    x = Margin + float(h - calibration.left) * (Width - 1 - 2 * Margin) / (calibration.right - calibration.left);
    y = Margin + float(v - calibration.top) * (Height - 1 - 2 * Margin) / (calibration.bottom - calibration.top);
    x = constrain(x, 0.f, Width - 1.f);
    y = constrain(y, 0.f, Height - 1.f);
}

// A press needs two readings in a row. Small jitter is smoothed, real motion
// passes straight through, so the pen is not made to lag.
bool sense(float& x, float& y) {
    static int hits = 0;
    static float fx = 0, fy = 0;
    int a, b;
    if (!touch.read(a, b)) {
        hits = 0;
        return false;
    }
    float rx, ry;
    locate(a, b, rx, ry);
    if (++hits < 2) {
        fx = rx, fy = ry;
        return false;
    }
    const float d = hypotf(rx - fx, ry - fy);
    const float k = constrain(d / 6, 0.35f, 1.f);
    fx += (rx - fx) * k;
    fy += (ry - fy) * k;
    x = fx, y = fy;
    return true;
}

// ------------------------------------------------------------------ chase

chase::Chase hand;
uint32_t lastChaseUs;
uint32_t reportUs, reportFrames, reportComposed, reportFast, reportSent;
uint32_t reportUpdateUs, reportDrawUs, reportWorstUs;

bool startChase() {
    if (!calibrated) runCalibration();
    hand.seed(esp_random());
    if (!hand.begin(handStart, uintptr_t(handEnd) - uintptr_t(handStart), frame)) {
        Serial.println("Knock: the touch mode could not start (hand sprites or memory).");
        return false;
    }
    mode = Mode::Chase;
    startSender();
    hand.drawAll(queueRect, nullptr);
    lastChaseUs = reportUs = micros();
    reportFrames = reportComposed = reportFast = reportSent = 0;
    reportUpdateUs = reportDrawUs = reportWorstUs = 0;
    sendBusyUs = 0;
    Serial.printf("Knock: touch mode, %u bytes of memory left\n", unsigned(ESP.getFreeHeap()));
    return true;
}

void chaseStep() {
    float x = 0, y = 0;
    const bool pressed = sense(x, y);
    const uint32_t now = micros();
    const float dt = (now - lastChaseUs) * 1e-6f;
    lastChaseUs = now;
    hand.pace(dt * 1e3f);
    hand.update(dt, pressed, x, y);
    const uint32_t drawn = micros();
    const chase::Stats stats = hand.draw(queueRect, nullptr);
    const uint32_t done = micros();
    ++reportFrames;
    reportComposed += stats.composed;
    reportFast += stats.fast;
    reportSent += stats.sent;
    reportUpdateUs += drawn - now;
    reportDrawUs += done - drawn;
    reportWorstUs = std::max(reportWorstUs, done - now);
    if (done - reportUs > 3000000u) {
        // Times are a frame's average in ms: behaviour and membrane, composing
        // tiles (with any wait for room in the queue), and core 0 sending
        // them meanwhile; then the slowest frame. Touch reading is the rest.
        const float seconds = (done - reportUs) * 1e-6f, n = reportFrames;
        Serial.printf("Knock: touch mode %.1f fps; %.1f update + %.1f compose ms, %.1f send ms on core 0, worst %.1f ms; "
                      "%.0f tiles composed (%.0f shadow only), %.0f sent, budget %d; %s\n",
                      n / seconds, reportUpdateUs / n / 1e3f, reportDrawUs / n / 1e3f, sendBusyUs / n / 1e3f,
                      reportWorstUs / 1e3f, reportComposed / n, reportFast / n, reportSent / n, hand.budget(),
                      chase::Chase::name(hand.state()));
        reportUs = done;
        reportFrames = reportComposed = reportFast = reportSent = 0;
        reportUpdateUs = reportDrawUs = reportWorstUs = 0;
        sendBusyUs = 0;
    }
}

// ------------------------------------------------------------------- modes

void saveMode() {
    Preferences store;
    store.begin("knock", false);
    store.putUChar("mode", uint8_t(mode));
    store.end();
}

void switchMode() {
    if (mode == Mode::Film) {
        if (!startChase()) return;
    } else {
        waitSent();  // the panel and frame[] are the film's again
        hand.end();
        startFilm();
    }
    saveMode();
    Serial.printf("Knock: %s\n", mode == Mode::Chase ? "touch mode" : "film");
}

// A press of BOOT switches. RST cannot do it: on this chip a reset from the
// RST button looks the same as plugging the board in.
bool bootPressed() {
    static bool down = false;
    static uint32_t since = 0;
    const bool low = digitalRead(BootButton) == LOW;
    const uint32_t now = millis();
    if (low && !down) {
        if (since == 0) since = now;
        if (now - since >= 30) {
            down = true;
            return true;
        }
    } else if (!low) {
        down = false;
        since = 0;
    }
    return false;
}
}  // namespace

void setup() {
    Serial.begin(115200);
    pinMode(BootButton, INPUT_PULLUP);
    if (!openFilm()) {
        filmPayload = nullptr;
        Serial.println("Knock: the embedded film could not be decoded.");
    }
    initDisplay();
    touch.begin();
    calibrated = loadCalibration("knock") || loadCalibration("met-turn");
    const bool held = heldAtBoot();
    Preferences store;
    store.begin("knock", true);
    Mode wanted = Mode(store.getUChar("mode", uint8_t(Mode::Film)));
    store.end();
    if (held) {
        // Holding the screen during RST recalibrates, then goes to the touch mode.
        runCalibration();
        wanted = Mode::Chase;
    }
    if (wanted == Mode::Chase && startChase()) {
        saveMode();
    } else {
        startFilm();
    }
    digitalWrite(Backlight, HIGH);
    Serial.printf("Knock: %u film frames, %s, %s. Press BOOT to switch.\n", unsigned(frameCount),
                  CYD_ST7789 ? "ST7789" : "ILI9341", mode == Mode::Chase ? "touch mode" : "film");
}

void loop() {
    if (bootPressed()) switchMode();
    if (mode == Mode::Chase) {
        chaseStep();
    } else {
        filmStep();
    }
}
