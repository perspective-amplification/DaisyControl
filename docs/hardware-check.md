# Hardware check

Steps for the owner to check the app against a real pedal. The app's tests and demo mode run without one; these are the checks only a pedal can make. Each step says what the app sends to the pedal and what to look for. Steps that change the pedal are marked **changes the pedal**.

Record for each run: the date, the browser and its version, the pedal's build (stereo or amp) and the firmware version the app shows. Note anything that differs from "Look for", with the log's last lines (the Log section can be copied).

## Before starting

- DaisyFX at fb1d6d0 or later (protocol version 12) on the pedal, stereo build first; repeat the marked steps on an amp build. DaisyFX v0.5.0 is protocol version 11, which this app no longer supports: it connects, but offers only the firmware details, the log and firmware update. There is no release with version 12 yet, so build and flash it from DaisyFX's `main`; DaisyFX v0.6.0 is planned once phase 7 is done.
- Serve the app (`python -m http.server 8000 --bind 127.0.0.1`) and open http://localhost:8000/ in Chrome or Edge, reloading with Ctrl+Shift+R.
- Back up anything on the pedal worth keeping first: step 2.3 does this for the sounds, and step 5.1 for the configuration.

## 1. Connecting

1. Click Connect and choose the pedal's port. Sends `HELLO`, then `SET_LOG_LEVEL`, then reads the effect list, the current effect, the sounds, the settings, the configuration's first page, `LIMITS` and `COSTS`. Look for: Connected, the firmware details, protocol version 12, and every section filled in, with no warnings in the log from the app.
2. Unplug the USB cable, then plug it back in. Look for: "The pedal was disconnected", then reconnecting by itself within about 10 s.

## 2. Sounds

1. Play another sound from the list. Sends `SELECT_SOUND`. Look for: the pedal changes sound, and the Effect section shows it.
2. Turn a knob on the pedal. Look for: the value moving in the Effect section, and "edited, not saved".
3. Back up to file. Reads the sound list. Look for: a `daisycontrol-sounds-….json` file with every sound.
4. Save current sound (**changes the pedal**). Sends `SAVE_SOUND` after the confirmation. Look for: the edited mark cleared, and the sound keeping its values after playing another and coming back.
5. Rename, move and add a sound, then Write changes (**changes the pedal**). Sends `PUT_SOUNDS` after the confirmation, which lists the changes. Look for: the pedal's own list matching, and the sounds playing as before.
6. Restore from file the backup from 2.3, then Write changes (**changes the pedal**). Look for: the list as it was.

## 3. Chains

1. Play a sound on a chain. Reads `GET_CHAIN`. Look for: "How this chain is built" describing the chain as DaisyFX's chain file has it (blocks, fixed values, controls, mappings), and notes on the parameters the chain sets.
2. Change a free inner parameter. Sends `SET_PARAMETER` for that node. Look for: the sound changing as expected, and "edited, not saved".
3. Turn a knob that a mapping uses. Look for: the derived inner parameters following, as the chain view's formulas say.

## 4. Settings

1. Change the tuner reference and the metronome level. Sends `SET_SETTING` for each change (**changes the pedal**, stored by the pedal about two seconds later). Look for: the pedal's settings menu showing the new values, and no audible dropout while it stores them.
2. Set the expression pedal heel to within 0.2 of the toe. Look for: a message saying they must be at least 0.2 apart; nothing is sent.
3. Open the settings menu on the pedal. Look for: the Settings controls turned off, with a note. Change a setting there and leave the menu. Look for: the new value in the page.
4. Amp build only: the cab rolloff, presence and level settings shown, in Hz and dB.
5. Put the settings back as they were.

## 5. Configuration

1. Download to file. Reads the whole configuration. Look for: a `.bin` file, and a source of built-in or stored.
2. Upload from file the file from 5.1 (**changes the pedal**). Sends `PUT_CONFIGURATION` after the confirmation; the pedal restarts. Look for: the pedal reconnecting by itself, "running the configuration …", the source now stored, and the same chains and sounds as before.
3. Look at Limits and costs. Look for: figures that are plausible against the pedal's log at startup, and a heap free figure above the reserve.
4. Optional: upload a configuration made with `chainc.py --config … --out file.bin`. Look for: the same outcome as 5.2.

## 6. Firmware (open from phase 5)

1. Amp build: update to the same or a newer release from Check for updates (**changes the pedal**). Look for: the steps of [firmware update](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/firmware-update.md) working, and the version in the firmware details afterwards.
2. Recovery: follow Recover a pedal with a pedal that starts normally (**changes the pedal**). Look for: the file written, and the pedal starting with it.

## Results

Write the outcome into [roadmap.md](../roadmap.md) under phase 6f (and phase 5 for section 6): what passed, on which build, firmware and browser, and anything that did not.
