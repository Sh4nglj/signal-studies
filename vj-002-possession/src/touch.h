#pragma once

#include <Arduino.h>
#include <SPI.h>

// The XPT2046 resistive touch controller of the ESP32-2432S028R, on its own
// SPI bus. Reads follow the XPT2046_Touchscreen library: check the pressure,
// then average the closest two of three samples on each axis.
class TouchPanel {
    static constexpr int Clock = 25, Miso = 39, Mosi = 32, Select = 33;
    static constexpr int Threshold = 400;
    SPIClass bus{VSPI};

    static int closest(int p, int q, int r) {
        const int pq = abs(p - q), pr = abs(p - r), qr = abs(q - r);
        if (pq <= pr && pq <= qr) return (p + q) / 2;
        if (pr <= qr) return (p + r) / 2;
        return (q + r) / 2;
    }

public:
    int pressure = 0;

    void begin() {
        pinMode(Select, OUTPUT);
        digitalWrite(Select, HIGH);
        bus.begin(Clock, Miso, Mosi, Select);
    }

    // Raw 12-bit positions on the panel's own two axes, while it is pressed.
    // Each transfer returns the previous conversion and starts the next one.
    bool read(int &a, int &b) {
        int as[3] = {}, bs[3] = {};
        bus.beginTransaction(SPISettings(2000000, MSBFIRST, SPI_MODE0));
        digitalWrite(Select, LOW);
        bus.transfer(0xB1);                         // Z1
        const int z1 = bus.transfer16(0xC1) >> 3;   // Z2
        const int z2 = bus.transfer16(0x91) >> 3;   // A, whose first sample is noisy
        pressure = max(0, z1 + 4095 - z2);
        const bool pressed = pressure >= Threshold;
        if (pressed) {
            bus.transfer16(0x91);
            as[0] = bus.transfer16(0xD1) >> 3;      // B
            bs[0] = bus.transfer16(0x91) >> 3;
            as[1] = bus.transfer16(0xD1) >> 3;
            bs[1] = bus.transfer16(0x91) >> 3;
        }
        as[2] = bus.transfer16(0xD0) >> 3;          // B, then power down
        bs[2] = bus.transfer16(0) >> 3;
        digitalWrite(Select, HIGH);
        bus.endTransaction();
        if (!pressed) return false;
        a = closest(as[0], as[1], as[2]);
        b = closest(bs[0], bs[1], bs[2]);
        return true;
    }
};
