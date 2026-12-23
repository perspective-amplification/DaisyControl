# Hardware check

Steps for the owner to check the app against a real pedal. The app's tests and demo mode run without one; these are the checks only a pedal can make. Each step says what the app sends to the pedal and what to look for. Steps that change the pedal are marked **changes the pedal**.

Record for each run: the date, the browser and its version, the pedal's build (stereo or amp) and the firmware version the app shows. Note anything that differs from "Look for", with the log's last lines (the Log section can be copied).

## Before starting

- The app in this repository works with protocol version 23 only; a pedal on any other version gets only the firmware details, the log and firmware update. Sections 1 to 15 were written as each phase was built, against the firmware of the day; where a section names an older protocol version or firmware, section 16 says what to look for now. Stereo build first; repeat the marked steps on an amp build, or, in section 16, everything.
- From v1.1.0 the sections are on tabs: Pedal (the Pedal and Effect sections), Sounds, Configuration (with the editor), Settings and firmware, and Log (with Browser support); Chains was added in v1.19.0, and Cab IRs, with an amp-build pedal connected, in v1.21.0. A step that names a section means that section on its tab.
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
3. Open the settings menu on the pedal (hold footswitches 1 and 2; protocol version 19). Look for: a note that it is open, and the setting selected on the pedal marked as E1 turns through them. Push E1 and turn E2 to change one. Look for: "Being changed on the pedal" and the value following. Change another in the page, which sends `SET_SETTING` (**changes the pedal**). Look for: the new value on the pedal's display. Leave the menu. Look for: both values kept, also after a restart.
   Select Exp Pedal, push E1 and change the heel in the page. Look for: a refusal naming the sweep. Rock the pedal and push E1. Look for: the new heel and toe in the page.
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

## 7. Chain editor

Back up the sounds (2.3) and the configuration (5.1) first: these steps replace both.

1. Edit running configuration. Reads the whole configuration, then describes each effect type the chains use (`DESCRIBE_TYPE`, one request per type). Look for: every chain listed with Edit chain (none kept as a record only), no message that a type could not be described, and No problems found.
2. Open a factory chain with Edit chain. Sends nothing. Look for: its blocks and effects as DaisyFX's chain file has them, and a Description that agrees with "How this chain is built" in the Effect section for the same chain.
3. Close the editor, then New configuration. On the Chains tab choose a First effect and press New chain, then add a second effect, wrap one in a parallel block, add a control on knob 1 with a mapping to an effect's parameter, and a fixed value. Sends nothing but `DESCRIBE_TYPE` for types not yet described. Look for: No problems found, and an estimate within the pedal's limits.
4. Upload to pedal (**changes the pedal**). Sends `PUT_CONFIGURATION` after the confirmation; the pedal restarts. Look for: the confirmation counting the sounds that are not in it; the pedal reconnecting and running the new configuration; the chain sounding as its description says; knob 1 moving the mapped parameter as the mapping's formula says; the Effect section showing the control.
5. Save a sound on the new chain (**changes the pedal**, `SAVE_SOUND`). Then Edit running configuration, move an effect in the chain, and upload (**changes the pedal**). Look for: the sound kept, playing as saved.
6. Narrow the control's range below the saved sound's value. Look for: the warning in the checks and the confirmation. Upload (**changes the pedal**) and write down what the pedal does with that sound (kept, Invalid or refused): the protocol does not say, and this answers it for this firmware.
7. Raise the chain's schema version and upload (**changes the pedal**). Look for: the sounds with values on that chain shown as Invalid, kept in the list, passing audio through.
8. Save as JSON and Save as .bin, then Open file in editor for each. Look for: the files opening with the same chains, and Upload from file in the Configuration section accepting the JSON.
9. If a touch screen is to hand: drag a node in the chain editor's List view by its handle with a finger. Look for: the drop line, and the node moving. The app's own checks could not try touch.
10. Put the pedal back: Upload from file the configuration from 5.1, and Restore from file the sounds from 2.3 (**changes the pedal**).

## 8. The pedal picture (protocol version 13)

Sends only what connecting sends (section 1), and `SELECT_SOUND`, `SET_PARAMETER` and `SET_BYPASS` where a step says so. Watch "The pedal" at the top of the Effect section beside the pedal itself.

1. Connect. Look for: protocol version 13; "The pedal" showing K1 to K6, E1, E2, Up, Dn, BP and TT, and 8 display rows above the status line; the pedal's display with its status line on a row of its own.
2. Play a sound on a single effect, then one on a chain. Sends `SELECT_SOUND`. Look for, each time: every knob listed with the parameters the pedal's knob moves and "—" for the others; the display rows in the same order and with the same names as the pedal's display; the title with `*` only after an edit; the knobs the sound uses marked "Waiting for pickup".
3. Turn a knob slowly through its parameter's value. Look for: "Waiting for pickup" going when the pedal takes the knob over, not before, and the value following the knob after that.
4. Change that parameter in the Effect section below. Sends `SET_PARAMETER`. Look for: the knob waiting for pickup again.
5. Turn E1 through the rows, then push E1, turn E2 and push E1 again. Look for: the outlined row following the pedal's highlight; the row filled in while editing, and the value changing with E2; the fill going when editing ends.
6. Select a delay's Time with E1 and push E2. Look for: Time changing between milliseconds and tempo on both the pedal and the page.
7. Press BP, then hold TT. Sends nothing from the app. Look for: BP lit while bypassed, TT lit while the metronome is on; both clearing when switched off again.
8. Hold Dn for the tuner, then leave it; hold Up for the sound menu, then leave it. Look for: "No sound to show" with no row selected while in the tuner or the menu, and the picture coming back afterwards.
9. Play a sound with an effect on the expression pedal (the wah), with a pedal plugged into EP if one is to hand. Look for: the note "On the expression pedal (EP)" naming its parameter, and its value following the pedal.
10. Play a sound with a parameter on no knob and no row, or a chain with inner parameters. Look for: the notes below the picture naming them or counting them, and each link going to its row below.
11. On an amp build, repeat 1, 2 and 5.

## 9. Putting controls on knobs in the chain editor (phase 8c)

Back up the sounds (2.3) and the configuration (5.1) first: step 5 replaces the configuration. Needs DaisyFX v0.6.0 or later.

1. Connect, Edit running configuration, Edit chain on a factory chain, then Disconnect with the editor still open. Sends what 7.1 sends, then nothing. Look for: "On the pedal" saying "This pedal" while connected, and after disconnecting that it shows the last pedal seen on this device, with 6 knobs and 8 rows. Connect again.
2. With the factory chain open, look for: each knob listing the controls the chain puts on it, and the display's rows in the order the pedal shows them for a sound on that chain (compare with "The pedal" in the Effect section).
3. Using only the keyboard (Tab, the knob menus, the row buttons): put a control on a free knob, move a row up, hide a row and show it again, then Undo each. Sends nothing. Look for: each change and each Undo announced in the status line, the focus staying on the menu or button used, and the chain as it was after the last Undo.
4. With a mouse (and, if a touch screen is to hand, a finger): drag a control onto another knob that has one, drag a row to the top, and select an effect in the tree and drag one of its free parameters onto a free knob. Sends nothing. Look for: the shared-knob warning in the checks; the new control in Controls with the parameter's name and range and one mapping; no problems in the checks; parameters the chain already sets explaining why they cannot be dragged.
5. Upload to pedal (**changes the pedal**). Sends `PUT_CONFIGURATION` after the confirmation; the pedal restarts. Play a sound on the chain. Look for, on the pedal: the knobs moving the controls the editor put on them (both controls on the shared knob, each taking over when the knob reaches its value); the display's rows in the editor's order; the new control's knob moving its parameter across the parameter's whole range. "The pedal" in the Effect section should show the same.
6. Put the pedal back: Upload from file the configuration from 5.1, and Restore from file the sounds from 2.3 (**changes the pedal**).

## 10. Protocol version 14 and Suggest controls (phase 8d)

Flash a DaisyFX build with protocol version 14 first (DaisyFX v0.7.0 or later). Back up the sounds (2.3) and the configuration (5.1): step 5 replaces the configuration.

1. Connect. Sends what section 1 sends. Look for: protocol version 14 and no message to update the firmware; every section filled in; "The pedal" in the Effect section as in section 8.
2. Edit running configuration, then Edit chain on a factory chain. Look for: under "On the pedal", the Suggest controls button enabled, with its hint naming Mix K1, Depth K2, Rate K3, Feedback K4 and Subdivision K5.
3. Put a control with a macro role on another knob (with its knob menu), and another control on that role's knob. Press Suggest controls. Sends nothing. Look for: the status line saying, role by role, which control went on which knob, which took a role from what it maps to, and which was taken off a knob; the knobs in "On the pedal" matching; no shared-knob warning in the checks. Press it again: "Nothing to change". Undo: the chain as it was before.
4. Press it again, and read what it did to each control that took a role from what it maps to. Write down any that does not belong on that role's knob: the rule (a control with no role takes the role of the parameter it maps to first) is the owner's, and this is where it is tried on real chains.
5. Upload to pedal (**changes the pedal**). Sends `PUT_CONFIGURATION` after the confirmation; the pedal restarts. Play a sound on the chain. Look for: each role's control moving on its knob on the pedal (Mix on K1 and so on), and "The pedal" in the Effect section showing the same.
6. Put the pedal back: Upload from file the configuration from 5.1, and Restore from file the sounds from 2.3 (**changes the pedal**).
7. On an amp build, repeat 1 and 2.

## 11. Trial on an Android tablet (phase 9a)

This trial finds out what the tablet's browser can do; a step that fails is a result, not a fault. Rewritten 2026-12-19 for DaisyControl v1.6.0 and DaisyFX v1.1.0.

**What to use.** The published app, https://perspective-amplification.github.io/DaisyControl/ (v1.6.0 or later: the footer shows the version), in Chrome. Web Serial and WebUSB need a secure page, and the tablet cannot open this computer's localhost. The pedal on DaisyFX v1.1.0 or later (any other protocol version gets only the firmware details, the log and the firmware update), either build; the Daisy Seed 3 pedal, with a USB-C to USB-C cable that carries data (not a charge-only cable). If the tablet has one USB-C port, it powers the pedal's Seed over the cable; the pedal's own supply can be on too. Write down each result, including any message the browser shows.

1. Open the app. On the Log tab, under Browser support, write down: the tablet's make and model, its Android version (Settings, About), what "This browser says it is" shows, and whether Secure page, Web Serial and WebUSB are each available. Look for: on the Settings and firmware tab, no "Windows driver for update mode"; if Web Serial is missing, a note by Connect on the Pedal tab saying so, with Connect and Choose port… disabled.
2. Try demo, on the Pedal tab. Look for: the demo working as on the computer (the demo controls, a sound chosen, a parameter edited), and the six tabs easy to reach with a finger in both orientations. On the Configuration tab, Edit running configuration, then Edit chain on a chain: drag a control by its handle onto a knob, and an effect type into the tree, by finger, with the page scrolling when a drag is held near its top or bottom edge; Undo reverses each. Note anything too small, cut off, or that cannot be done by touch.
3. Plug the pedal in, then Connect on the Pedal tab. From DaisyControl v1.7.0, Browser support (on the Log tab) says "Connects to the pedal with: WebUSB" on Android, and Choose port… reads Choose device…: Chrome on Android offered Web Serial no USB port (first run, 2026-12-19). If it says Web Serial, set Connect with, just below it, to WebUSB (from v1.7.1; Chrome asking for desktop sites calls itself Linux). If opening fails, write down the whole message: from v1.7.1 it names the step that failed and gives the browser's own words. Sends what section 1 sends (`HELLO`, then reads). Write down: whether the browser offers the pedal (it lists only devices with the pedal's USB IDs), and what happens. If it connects, look for: the pedal's firmware and build under Settings and firmware, the effect and sounds as on the computer, and the log streaming on the Log tab. Choose a sound, turn a parameter, and on the Sounds tab Back up to file (note where the file goes). Then Disconnect, unplug the cable and plug it in again: note whether Connect finds the pedal without asking again.
4. Update mode, writing nothing (skip if WebUSB is missing). On the computer, put the pedal in update mode, where it stays until power is removed: DaisyFX's test page (`tools/link-test`, served on localhost), Connect, then Enter bootloader. Move the cable to the tablet. In the app, with no pedal connected, on Settings and firmware tap Recover a pedal to open it (it starts closed, and is shown only while no pedal is connected), choose the pedal's Build, then Find releases and Use this release (fetched from the DaisyFX release site). Press Select pedal in update mode… and, in the app's confirmation, Choose the pedal and write: nothing is written unless a device is chosen in the browser's list that follows. Write down: whether that list offers the pedal (as "DFU in FS Mode") and what the page says. Close the list without choosing it. To leave update mode, remove all power from the pedal (USB and supply), then restore it.
5. Only if you choose to (**changes the pedal**): update the pedal from the tablet. Connect, under Update use Check for updates and Use this release for the version it already runs (the confirmation warns it is the same version, which is harmless), then Update pedal… and confirm. Sends `ENTER_BOOTLOADER`, then writes the firmware. Write down: whether the browser asks to choose the pedal in update mode the first time, whether the write completes, and whether "Update confirmed" appears after the pedal restarts.

Report: the tablet, its Android and Chrome versions, and for each step what happened. Also: whether the drop-downs (the Theme choice, and Build in Recover a pedal) open easily by touch and show their options in the light theme. The first run (2026-12-19, v1.6.0) found Web Serial offering no USB port, which is why v1.7.0 connects over WebUSB on Android. With v1.7.1 the same day, Connect over WebUSB worked, and the drop-downs worked in both themes (owner's report). Section 12 (installing and offline use) can be run on the tablet too: say so if you do.

## 12. Installing and offline use (phase 9d)

On the computer, in Chrome or Edge, with the published app (https://perspective-amplification.github.io/DaisyControl/), which must include phase 9d. No pedal is needed until step 4.

1. Open the app and reload it once. Look for: the browser offering to install it (an install icon in the address bar, or Install DaisyControl in the menu). Install it. Look for: the app opening in its own window with the knob icon.
2. Turn off the network (Wi-Fi off or cable out) and close the app. Open it again. Look for: the page opening as before; Try demo working; no "A new version" banner.
3. Still offline, under Recover a pedal choose a Build and press Find releases (nothing is written). Look for: a message that the internet connection is needed and that a firmware file already on this device can still be written.
4. Still offline, connect the pedal. Look for: it connecting and working as online (play a sound, turn a parameter).
5. Turn the network back on. After the next change to the app is published, open it. Look for: "A new version of DaisyControl is ready" with a Reload button, and nothing changing until Reload is pressed; then the page reloads, disconnecting the pedal.

## 13. Protocol version 15 (phase 10)

Needs a DaisyFX build with protocol version 15: DaisyFX v0.8.0 once released, or before that a build of DaisyFX `main` with the version 15 changes (`make PLATFORM=stereo`, giving `build-stereo/Perspective.bin`). Serve the app from this repository, not the published one, until v0.8.0 is out. Back up the sounds (2.3) and the configuration (5.1) first, with the firmware the pedal has: step 4 replaces both.

1. Connect a pedal on v0.7.0. Look for: the message that the firmware uses protocol version 14 and this app needs version 15, with only the firmware details, the log and firmware update offered. Under Firmware, Choose a .bin file the version 15 build and write it (**changes the pedal**). Sends `ENTER_BOOTLOADER` after the confirmation, then the firmware write. Connect again. Look for: protocol version 15 and no message to update the firmware; every section filled in.
2. Hold footswitch 1 to open the sound menu on the pedal. Sends nothing. Look for: "sound menu open" after the sound in the Effect section, its note that parameters and sounds can be changed when the menu is closed, the same in the Sounds section's status; Play, Save current sound, Write changes, configuration upload and every parameter control disabled; Bypass still enabled, and working (sends `SET_BYPASS`). Hold footswitch 1 again to close the menu. Look for: all of it back as before, without reconnecting.
3. In the Sounds section, move a sound with Up or Down and press Write changes. Sends `GET_SOUNDS` (nothing changes yet). With the confirmation still open, on the pedal open the sound menu, choose Save, and close the menu. Then press Write to pedal (**would change the pedal**: here it should not). Sends `PUT_SOUNDS`. Look for: the message that the pedal's sounds changed after they were read and nothing was replaced, your move still shown as not yet on the pedal, the pedal's list as it was, and in the log "Sounds: upload refused, the list changed since it was read". Press Write changes again. Look for: the confirmation's line that the pedal's list has changed since you started. Write to pedal (**changes the pedal**). Look for: the list written, with your move, and the draft gone.
4. Edit running configuration, then Edit chain on a chain that a sound in the list plays with a value of one of its controls changed. Narrow that control's range so the sound's value falls outside it (for example a Mix of 0.25 with the range raised to 0.5 to 1). Look for: the warning that the sound's values no longer fit, saying the pedal keeps it but shows it as Invalid. Upload to pedal (**changes the pedal**). Sends `PUT_CONFIGURATION` after the confirmation; the pedal restarts. Connect again and play that sound. Look for: `?? Invalid ??` on the pedal and the signal passed through dry; the Effect section saying the sound is invalid, including that its values may not fit the effect; in the log from start-up "Sound n (key): invalid, a value the chain cannot take" and a count of sounds that cannot be played.
5. Put the pedal back: Upload from file the configuration from 5.1, and Restore from file the sounds from 2.3 (**changes the pedal**). Look for: the restore going through (it sends the list version read just before its confirmation).
6. On an amp build, repeat 1 and 2.

## 14. Protocol version 16 (phase 11)

Needs a DaisyFX build with protocol version 16: DaisyFX v0.9.0 once released, or before that a build of DaisyFX with the version 16 changes (`make PLATFORM=stereo`, giving `build-stereo/Perspective.bin`). Serve the app from this repository, not the published one, until v0.9.0 is out. This app cannot read a pedal on v0.8.0, so back up after step 1, which keeps the stored sounds and configuration: steps 4 to 6 replace both.

1. Connect a pedal on v0.8.0. Look for: the message that the firmware uses protocol version 15 and this app needs version 16, with only the firmware details, the log and firmware update offered. Under Firmware, Choose a .bin file the version 16 build and write it (**changes the pedal**). Sends `ENTER_BOOTLOADER` after the confirmation, then the firmware write. Connect again. Look for: protocol version 16 and no message to update the firmware; every section filled in. Then back up the sounds (2.3) and the configuration (5.1).
2. Edit running configuration (sends `GET_SOUNDS` and `GET_CONFIGURATION`). On the pedal, open the sound menu, choose Save, and close the menu. Press Upload to pedal. Sends `GET_SOUNDS` (nothing changes yet). Look for: the confirmation's last line, that the pedal's sounds have changed since the editor read them and that such a change is lost. Cancel. Nothing is sent.
3. Press Upload to pedal again. With the confirmation still open, on the pedal open the sound menu, choose Save, and close the menu. Then press Replace and restart (**would change the pedal**: here it should not). Sends `PUT_CONFIGURATION`. Look for: under the editor's buttons, the message that the pedal's sounds changed while the question was open and nothing has changed; the editor still open with the draft; no restart; in the log "Configuration …: upload refused, the sound list changed since it was read".
4. Leaving the editor open (it hides the Pedal section), switch the pedal off and on again and let the page connect to it again (press Connect if it does not). Press Upload to pedal. Look for: the confirmation's line that the pedal has disconnected or restarted since the editor read its sounds, so the app cannot tell whether they have changed. Replace and restart (**changes the pedal**). Sends `PUT_CONFIGURATION`; the pedal restarts. Look for: the message that it restarted and is running the configuration; the sound list is the editor's (the sounds saved in steps 2 and 3 are gone, as warned).
5. A configuration without sounds is not compared. Close the editor, then New configuration; choose a Missing effect and press Put back. Press Upload to pedal. Look for: the line that it has no sounds, so the pedal's sound list stays as it is, and no line about the sounds having changed. With the confirmation open, save a sound on the pedal as in step 3, then Replace and restart (**changes the pedal**). Look for: the upload going through and the pedal restarting; the sound list as it was after your save, with sounds on chains the new configuration does not have shown as invalid. A configuration with no sounds sends the list version too; the pedal does not compare it.
6. Put the pedal back: Upload from file the configuration from step 1 (5.1), and Restore from file the sounds from step 1 (2.3) (**changes the pedal**). Look for: both going through. Each sends the list version read just before its confirmation; to check the file path's refusal too, save a sound on the pedal while the configuration upload's confirmation is open first, and look for the same message as in step 3 in the Configuration section, then upload again.
7. On an amp build, repeat 1 and 3.

## 15. Protocol version 17 (phase 12)

Needs a DaisyFX build with protocol version 17: DaisyFX v0.10.0 once released, or before that a build of DaisyFX with the version 17 changes (`make PLATFORM=stereo`, giving `build-stereo/Perspective.bin`). Serve the app from this repository, not the published one, until v0.10.0 is out. This app cannot read a pedal on v0.9.0, so back up after step 1: step 3 replaces the configuration.

No effect DaisyFX has uses more than 8 rows, and the default chains use at most 8, so this section moves two of a default chain's controls past them in the editor. A control on "After the last row in use" past row 8 is left to DaisyFX's host tests and this app's tests, as its row depends on the order of the chain's controls. The retired preset messages are not checked here: neither this app nor DaisyFX's test page sends them; DaisyFX's host link tests check that the pedal answers them `UNKNOWN_TYPE`.

1. Connect a pedal on v0.9.0. Look for: the message that the firmware uses protocol version 16 and this app needs version 17, with only the firmware details, the log and firmware update offered. Under Firmware, Choose a .bin file the version 17 build and write it (**changes the pedal**). Sends `ENTER_BOOTLOADER` after the confirmation, then the firmware write. Connect again. Look for: protocol version 17 and no message to update the firmware; every section filled in. Then back up the sounds (2.3) and the configuration (5.1).
2. Play a sound on the default chain Mysterious (sends `SELECT_SOUND`); if no sound uses it, add one in step 3's editor before uploading, and play it after step 3. Look for: on the pedal and in "The pedal", its eight controls on rows 1 to 8, as before, and no scroll bar.
3. Edit running configuration (sends `GET_SOUNDS` and `GET_CONFIGURATION`), and Edit chain on Mysterious. Under its controls, Edit… Time, set Display to A given row and Row to 12; Edit… Down+ and set Row to 13. Look for: under "On the pedal", Time "(row 12)" and Down+ "(row 13)" after K6 Space, a dashed line before them, and the note that the pedal shows 8 rows at a time and E1 scrolls to those after the line; the Row field goes no higher than 32. Upload to pedal, then Replace and restart (**changes the pedal**). Sends `PUT_CONFIGURATION`; the pedal restarts. Look for: no problem reported, and the pedal running the configuration.
4. Play the sound on Mysterious. Look for: on the pedal, rows 1 to 6 filled and rows 7 and 8 empty, row 1 selected, and a thin scroll bar at the right edge of the display with its white thumb at the top; in "The pedal", the same rows, a scroll bar beside them, and "On rows E1 scrolls to:" naming Time and Down+; in the Effect section, Time on Display row 12 and Down+ on Display row 13.
5. Turn E1 clockwise one step at a time. Look for, on the pedal and in "The pedal" alike: the selection moving down rows 1 to 6; then, skipping the empty rows, Time selected at the bottom of the view (rows 5 to 12), the thumb moved down; then Down+ (rows 6 to 13). Turn once more. Look for: the selection and view back at row 1, the thumb at the top. Turn back once. Look for: Down+ selected at the bottom of the view.
6. With Down+ selected, push E1 and turn E2, then push E1 again. Sends nothing. Look for: the value changing on the pedal and in the app, the title marked `*`.
7. Hold Dn for the tuner, then leave it. Look for: the same view and selection as before it. Press Up, then Dn, to change sound and come back (sends nothing). Look for: the view back at the top with row 1 selected.
8. Put the pedal back: Upload from file the configuration from step 1 (5.1), and Restore from file the sounds from step 1 (2.3) (**changes the pedal**). Look for: both going through.
9. On an amp build, repeat 1, 3, 4 and 5.

## 16. The v1.0.0 run (phase 13d)

The release gate for DaisyFX v1.0.0 and DaisyControl v1.0.0: every section, on both builds. Any failure stops the release: it is fixed, the build made again, and the sections it touches run again.

**What to run it with.** DaisyFX at the commit that will be tagged v1.0.0, with the compatibility changes of phase 13a committed: build both platforms there (`make PLATFORM=stereo` and `make PLATFORM=amp`, giving `build-stereo/Perspective.bin` and `build-amp/Perspective.bin`). Its version shows as `v0.10.0-n-g…` (not `-dirty`); write down the commit. After the run passes, that commit is tagged, so the release is built from the same code. The app is this repository's at the commit to be tagged v1.0.0, served locally as in Before starting (it is not published until 13e). Write down the browser and its version.

**Overrides for this run.** Where a step of sections 1 to 15 says to look for a protocol version, look for 17. Skip the first step of sections 13, 14 and 15 (each updates from the firmware before it; step 16.2 does that once); start them at step 2. Skip section 11 (the tablet trial does not gate v1.0.0). Where a step says to use an older firmware (v0.6.0, v0.7.0), the candidate build stands for it. A section's own "On an amp build, repeat …" step is covered by running everything again on the amp build.

On the stereo build:

1. With the pedal on DaisyFX v0.10.0 (from the release site), connect. Look for: DaisyControl v1.0.0 in the footer, in Browser support and as the log's first line; protocol version 17 in the firmware details, with no note about newer firmware. Back up the sounds (2.3) and the configuration (5.1), and write down every setting's value in the Settings section. Open the backup file in a text editor. Look for: an `app` entry, after `created`, with `name` DaisyControl and `version` v1.0.0.
2. Under Firmware, Choose a .bin file the candidate's build and write it (**changes the pedal**). Sends `ENTER_BOOTLOADER` after the confirmation, then the firmware write. Look for: the confirmation saying the file is newer than the pedal's firmware, with no warning about stored data. Connect again. Look for: the candidate's version and protocol version 17; the sounds, the configuration (the same chains, and the same source) and every setting exactly as written down in step 1: the update kept them.
3. Run sections 1 to 10, then 13, 14 and 15 from step 2, with the overrides above. Section 6.2, Recover a pedal, is the recovery from no power: follow its steps as written, removing all power from the pedal, with the candidate's build as the file.
4. The update from the release site, and going back (**changes the pedal**). Under Firmware, Check for updates, and choose v0.10.0 from the releases listed. Look for: the download's size and hash checked, then the warning that it is older than the pedal's firmware, that an older firmware may not read what a newer one stored, to back up first, and that nothing is erased. Back up the sounds (2.3) and the configuration (5.1) first, then write it. Look for: the write, and the pedal connecting on v0.10.0, with its sounds, configuration and settings readable (no stored format changed between v0.10.0 and the candidate). Then write the candidate's build again from file. Look for: everything as before step 4.
5. Section 12, at http://localhost:8000/?sw in place of the published app (the worker is registered on this computer only with `?sw`): steps 1 to 4. Step 5 needs a published change, so it is run after the v1.0.0 publish (13e). Afterwards, uninstall the app and clear the site data of localhost:8000 (the browser's site settings), so later local work is not served from its cache.
6. Edit running configuration and Save as JSON. Open the file in a text editor. Look for: an `app` entry after the name, with `name` DaisyControl and `version` v1.0.0. Open it again with Open file in editor. Look for: it opening with no problems.

On the amp build: repeat 1 to 6, with the amp build's file, and section 4.4 (the amp's own settings).

When both builds pass, put the pedals back as they were (Upload from file and Restore from file, **changes the pedal**).

## 17. Switching builds

Needs DaisyControl v1.6.0 or later and a DaisyFX release with files for both builds. Every pedal runs either build; for the amp build's sound, patch the left output to the right input and send the right output to the amplifier. Run it on one pedal, the original one, say.

1. Back up the sounds (Sounds tab, Back up to file) and the configuration (Configuration tab, Download to file). On the Settings and firmware tab, note the settings.
2. Under Update, Choose a .bin file and pick the amp build's file (for example `DaisyFX-<version>-amp.bin` from the release). Look for: refused, saying the file is for the Amp build and to choose it under Build first. Update pedal… stays disabled.
3. Under Build, choose Amp. Look for: the file accepted, with the switch explained among its warnings. Check for updates now lists releases for the Amp build: Use this release instead of the file if you like.
4. Update pedal… (**changes the pedal**). Look for: the confirmation titled "Switch the pedal to the Amp build", naming the switch and what happens to the sounds, configuration and settings, its button "Switch to Amp". Confirm. Sends `ENTER_BOOTLOADER`, then writes the file.
5. Look for: "Update confirmed: the pedal now runs <version> on the Amp build"; Firmware shows Platform Amp; Build shows "Amp (this pedal)". The sounds and configuration are the same as in step 1; the settings too, with the cab settings added. The Log tab's start-up lines measure each chain again.
6. Switch back the same way, choosing Stereo under Build and the stereo build's file (**changes the pedal**). Look for: the same, now for the Stereo build, and the cab settings gone from the settings.
7. Disconnect and connect again. Look for: Build back on the pedal's own build.

## 18. On the Android tablet

A repeatable check after a change to connecting, touch, the layout or firmware update; section 11 is the first trial, with more to write down. Use the published app in Chrome, and the pedal on a USB cable that carries data. Before starting, back up the sounds (Sounds tab, Back up to file) and the configuration (Configuration tab, Download to file).

1. Connect on the Pedal tab. Sends what section 1 sends. Look for: the pedal listed, Connected, every section filled in, and "Connects to the pedal with: WebUSB" under Browser support on the Log tab.
2. Choose a sound, and drag a parameter by finger. Sends `SELECT_SOUND` and `SET_PARAMETER`. Look for: the pedal following, and a knob turned on the pedal showing in the app.
3. Unplug the cable, and plug it back in. Look for: "The pedal was disconnected", then either connected again by itself or Connect working at once. Write down which.
4. On the Sounds tab, Save current sound (**changes the pedal**). Sends `SAVE_SOUND` after the confirmation. Look for: the edited mark cleared. The backup made before starting should be in the tablet's downloads.
5. On the Configuration tab, Edit running configuration, then Edit chain. By finger, drag a control onto a knob and an effect type into the tree, scroll the page, and Undo. Look for: each working without scrolling the page by mistake, with the tablet held either way.
6. Install the app from Chrome's menu, turn off the network and open it. Look for: the app opening and Connect working as online.
7. Turn the network on. On Settings and firmware, Check for updates and update the pedal (**changes the pedal**; the version it already runs will do). Sends `ENTER_BOOTLOADER`, then writes the firmware. Look for: "Update confirmed" after the restart, with the sounds and configuration as they were. Afterwards, restore the sounds from the backup if step 4 saved something not wanted (**changes the pedal**).

## 19. Split blocks

Needs DaisyFX v1.4.0 and DaisyControl v1.9.0 or later. Run it on the stereo build with both outputs heard, then steps 5 and 6 as marked. With only the left output plugged in, every sound has both sides on the left, at half level, so steps 3 and 4 need both cables. With one amplifier, plug a spare cable into the other output, its far end connected to nothing, and swap the two: the pedal only looks for a plug in the right output. The results so far are in the [roadmap](../roadmap.md) ("Split blocks (dual mono)").

1. Back up the sounds (Sounds tab, Back up to file) and the configuration (Configuration tab, Download to file).
2. Either Open file in editor and choose DaisyFX's `configs/examples/split.json` (a chorus on the left and a drive on the right, a second chain with the right side dry, and sounds for steps 3 and 4), or build one: Edit running configuration, then Add chain from library or a new chain, then Edit chain, and Add Split, with a different, easily told apart effect on each side. Then Upload to pedal (**changes the pedal**). Look for: No problems found, and after the restart a cost for the chain on the Configuration tab near the editor's estimate. Write down both figures.
3. Play it. Listen for: only the left effect on the left output and only the right on the right. Delete one side's effect, upload again (**changes the pedal**), and listen for that side dry.
4. Put a control on a knob with a mapping to the Left level, and tick Mix to mono, then upload (**changes the pedal**). Listen for: the knob fading the left side only, and both sides on both outputs.
5. With Mix to mono off, plug in the left output only. Listen for: both sides in it (in the example, Right only then gives the drive on the left). Plug the right one in again: the left output of Right only goes silent.
6. On the amp build, upload the same configuration (**changes the pedal**). Listen for: both sides together at the amplifier.
7. Restore the configuration and the sounds from step 1 (**changes the pedal**).

## 20. The chain editor's drawing, by touch

Needs DaisyControl v1.10.0 or later, on the tablet. Steps 1 to 6 change only the editor's draft and send nothing that changes the pedal; with the pedal connected its own effects are there to add, and without it Try demo will do.

1. On the Configuration tab, Edit running configuration, then Edit chain on one with several effects (Mysterious), with the tablet held either way. Look for: the whole drawing, readable, wrapping onto rows where it needs to.
2. Put a finger on an empty part of the drawing and swipe up and down. Look for: the page scrolling and nothing moving in the chain.
3. Put a finger on a block and drag it onto another wire. Look for: the block's name by the finger, the amber mark where it will go, the page still, and the block moved when you let go. Then Undo.
4. Drag an effect in from the palette to just above or below a block. Look for: the two in parallel with no dry path. Then drag it to the bin under the drawing.
5. Drag Split in from the palette, then an effect onto each side. Look for: each going to the side marked.
6. Without dragging, tap a block, tap In parallel with it, and tap an effect. Look for: the new effect in parallel with the block.
7. If you keep the chain, upload the configuration (**changes the pedal**) and play it. Listen for: it sounding as it is drawn. Back up the configuration and sounds first, as in section 19.

With v1.11.0 or later, and the pedal connected (these too change only the draft):

8. Edit chain on a chain with a split. Look for: a value in each effect and a percentage under it, knob badges that match the knobs that work it, and double wires outside the split and single ones inside. On an amp build every wire is single.
9. Drag a knob from the strip under the drawing onto an effect, choose a parameter, then Undo. Look for: the page still while you drag, the effect marked, and the badge and the strip changing together.
10. Tap an effect, then tap a knob. Look for: the same question.

Write down anything you had to try twice, and whether scrolling and dragging got in each other's way.

## 21. Restore defaults

Needs DaisyFX v1.7.0 or later (protocol version 22) and DaisyControl v1.17.0 or later, on both builds. Everything saved on the pedal goes: Download to file first if you want any of it.

1. Change a setting (Tuner Ref, say) and Save current sound on any sound (**changes the pedal**).
2. On the Configuration tab press Restore defaults (**changes the pedal**). Sends `RESTORE_DEFAULTS` after the confirmation; the pedal restarts. Look for: the pedal reconnecting by itself, "with the chains and sounds built into its firmware", and the source saying built in, none stored.
3. On the Sounds tab. Look for: 27 sounds, Flanger just before Sandman, then Exciter and Wet/Dry/Wet, none invalid, and the saved sound back at its defaults. On the Settings tab: the setting from step 1 as you left it. Put it back.
4. Turn the pedal off and on. Look for: the same sounds, and the source still built in.

## 22. Cab impulse responses

Needs DaisyFX v1.8.0 or later (protocol version 23) and DaisyControl v1.18.0 or later, on the amp build, and one or two cabinet .wav files of your own. Patch the left output to the right input and listen to the right output, on headphones, an interface or a full-range speaker: a guitar speaker adds its own cabinet.

1. On the Cab IRs tab (before v1.21.0, on the Settings and firmware tab), Load… in slot 1 (**changes the pedal**). Sends `PUT_CAB_IR` after the confirmation. Look for: the file described correctly (rate, channels, length), and the name and length in the slot after.
2. Press Use (sends `SET_SETTING`), then Use the filters, a few times while playing. Look for: Cab in the settings list, and in the pedal's settings menu, following. Listen for: a gap too short to notice, no click, and a level near the filters'. Write down which is louder and by how much on Cab level.
3. Load a second into slot 2 and compare the two. Listen for: a similar level.
4. With one in use, play the heaviest sound (Mysterious) for 20 seconds, with the pedal's log level at Debug, then change sound. Look for: `Timing: … in play:` with `over a block 0 times`.
5. Turn the pedal off and on. Look for: the same impulse response in use.
6. Replace the one in use while playing (**changes the pedal**). Listen for: the new one, with no click but the moment of dry audio on the left output.
7. Delete one (**changes the pedal**). Look for: the slot empty, and the filters playing if it was in use.
8. Switch to the stereo build if convenient. Look for: no Cab IRs tab; and, back on the amp build, the tab with the slots as they were.

## Results

Write the outcome into [roadmap.md](../roadmap.md) under phase 6f ("Switching builds" under "After v1.0.0" for section 17, phase 5 for section 6, phase 7f for section 7, phase 8b for section 8, phase 8c for section 9, phase 8d for section 10, phase 10c for section 13, phase 11c for section 14, phase 12c for section 15, phase 13d for section 16, phase 9e for section 18, "Split blocks (dual mono)" for section 19): what passed, on which build, firmware and browser, and anything that did not.
