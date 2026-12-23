# Changelog

DaisyControl's releases, newest first. Each section is the release's notes on GitHub: the release workflow refuses a tag without one (`tools/release.js`). Write the section before tagging.

## v1.21.0

Works with DaisyFX v1.8.0 to v1.11.0 (protocol version 23), as v1.20.0 does; the pedal needs no update.

- Cab impulse responses have a tab of their own, Cab IRs, shown only while a pedal with the amp build is connected. They were on the Settings and firmware tab. The Cab setting, which chooses the one in use, is still in the settings list as well.
- The stereo build, which has no cab simulator, no longer lists them. It still keeps them, so they are there after a change back to the amp build.
- Checked with the demo pedal, not yet on a real one.

## v1.20.0

Works with DaisyFX v1.8.0 to v1.11.0 (protocol version 23). DaisyFX v1.11.0 is recommended: it has both new chains built in. Slide Harmony needs at least v1.10.1.

- New in Add chain from library: Slide Harmony, for the slide part of The Smiths' How Soon Is Now?, which adds a voice a minor third above the guitar and quick repeats that hold the note. A second voice and other intervals are there to choose.
- New in Add chain from library: Synth Lead, a fuzz made to sound like a synthesiser, for a solo like the one in Queen's I Want to Break Free. Play single notes.
- In the chain editor, a new control for a setting with a long list of options, such as the harmoniser's intervals, now offers those around its default, not the first 16.
- New since DaisyFX v1.9.1: a Harmoniser effect, with two voices at intervals you choose; and, in v1.11.0, an order for the built-in sounds that puts chains for any song before those made for one, and no click when you go back to a chain with a filter ahead of a drive.
- To get the new chains and order on a pedal with its own stored configuration, press Restore defaults after the firmware update (this deletes the sounds and configuration stored on the pedal), or add the chains from the library.
- Both chains were tried by the owner on a pedal, and their defaults are the owner's settings.

## v1.19.2

Works with DaisyFX v1.8.0 to v1.9.1 (protocol version 23), as v1.19.1 does; the pedal needs no update.

- New: a warning when the configuration open in the editor is no longer what the pedal is running, for example after its defaults were restored from another page, or with another pedal connected. It is on the Configuration and Chains tabs, with a button to open the pedal's own configuration, and in the question asked before an upload, which would put the old chains back.

## v1.19.1

Works with DaisyFX v1.8.0 to v1.9.1 (protocol version 23). DaisyFX v1.9.1 is recommended: it has these chains built in, and its fixes are below.

- Sandman is reworked: a new K3 Tight trims the bass before the distortion, which is put back after it, for tighter palm mutes, and the noise gate comes last. Sounds saved with the old Sandman do not work with the new one and need setting up again.
- Waterfall has more Swirl by default (75, not 55).
- The Metronome button's note on a sound that makes no click now says that a chain with a tempo makes one, which needs DaisyFX v1.9.1.
- New in DaisyFX v1.9.1: the metronome and the tempo light work in a chain that has a tempo but no delay, such as How Soon; Mod Delay plays all four metronome sounds, not only Bass; and the Tremolo's Square wave no longer clicks.
- To get the new Sandman and Waterfall on a pedal with its own stored configuration, press Restore defaults after the firmware update (this deletes the sounds and configuration stored on the pedal), or add the chains from the library.

## v1.19.0

Works with DaisyFX v1.8.0, v1.8.1 and v1.9.0 (protocol version 23). One new chain, Ducked Ambience, needs DaisyFX v1.9.0.

- New: a Chains tab. The chain editor has a tab of its own, with a list to go straight from one chain to another, New chain, and the ways to add a chain made elsewhere. It works on the same open configuration as the Configuration tab, with one Undo and one upload.
- With no pedal connected, a chain from the library or a file can now be opened, edited and saved. Uploading a configuration started that way replaces all of a pedal's chains.
- The configuration editor's Add buttons are above its list as well as below it. New chain has moved to the Chains tab, and a single effect is offered, as Put back, only when it is missing from the list.
- New in Add chain from library: Waterfall, for The Stone Roses' song; How Soon, for The Smiths' How Soon Is Now?, with two tremolos set by tap tempo; and Ducked Ambience, an echo and a reverb that drop while you play and swell up in the gaps.
- DaisyFX v1.9.0 has all three built in, each with a sound. A pedal with a stored configuration or sounds keeps its own after the update: press Restore defaults to get them (this deletes the sounds and configuration stored on the pedal), or add the chains from the library.
- The chain editor's table of values no longer makes the page too wide on a phone.
- The three chains were tuned in simulation and have not yet been tried on a pedal. The Chains tab has been checked with the demo pedal only.

## v1.18.1

Works with DaisyFX v1.8.0 and v1.8.1 (protocol version 23), as v1.18.0 does.

- Streets, in Add chain from library, is reworked for playing U2's Where the Streets Have No Name live. The dotted eighth is louder and slightly modulated, the second echo comes once, a little after the beat, both die away sooner, and the slapback is much quieter. Tap tempo still moves both echoes.
- New in Streets: Mod, and Spread, which moves one echo to each output for two amplifiers or headphones. Leave Spread at 0 with one amplifier.
- Sounds saved on the old Streets do not work on the new one. A chain already in your configuration is not changed: add the new one from the library, or update the pedal to DaisyFX v1.8.1, which has it built in, and press Restore defaults (this deletes the sounds and configuration stored on the pedal).
- Tried by the owner on a pedal. Spread has been checked only by the tests.

## v1.18.0

Needs DaisyFX v1.8.0 (protocol version 23). With an older pedal the app offers only the firmware details, the log and the firmware update: update the pedal in Settings and firmware.

- New on the Settings and firmware tab: Cab impulse responses. Load recordings of guitar cabinets from .wav files into the pedal's 8 slots, and choose which one the amp build's right output plays through in place of the cab simulator's filters. The app comes with none.
- The app converts a file for the pedal: one channel, at 48 kHz, without the quiet before the sound, up to 43 ms long, and at an even level. It says what it will do before anything is sent.
- The pedal keeps impulse responses through firmware updates and Restore defaults, but cannot send one back, so keep your files. The stereo build keeps them and does not play them.
- On the amp build, DaisyFX v1.8.0 leaves room for an impulse response, so the processor limits for a chain are lower: a warning at 57% (was 70%), and left out at 72% after an upload (was 85%) or at 79% on any other startup (was 92%). The built-in chains are all under the warning level.
- Tried by the owner on the amp build, with the app run on a computer. Not yet tried on the tablet.

## v1.17.0

Needs DaisyFX v1.7.0 (protocol version 22). With an older pedal the app offers only the firmware details, the log and the firmware update: update the pedal in Settings and firmware.

- New on the Configuration tab: Restore defaults. After a confirmation, the pedal deletes its stored sounds and configuration and restarts with the chains and sounds built into its firmware. Its settings stay as they are. To keep any of what is on the pedal, use Download to file first.
- With DaisyFX v1.7.0, a firmware update brings its new built-in sounds as well as its chains, until you save a sound or upload a configuration. A pedal that has run earlier firmware already has a stored sound list, so press Restore defaults once after updating to get this.
- DaisyFX v1.7.0's built-in configuration adds Exciter and Wet/Dry/Wet, each with a sound, and a second Flanger sound just before Sandman.
- Tried by the owner on the stereo and amp builds, with the app run on a computer. Not yet tried on the tablet.

## v1.16.0

Needs DaisyFX v1.6.0 (protocol version 21). With an older pedal the app offers only the firmware details, the log and the firmware update: update the pedal in Settings and firmware.

- The Pedal tab now does what the pedal's own controls do:
  - Choose a sound from a list.
  - Tuner, Metronome and Expression volume buttons. A note says when the tuner is muting the pedal, and when the metronome is on but the sound makes no click.
  - While the tuner is open, the note and how far it is out are shown as on the pedal.
- The drawing of the pedal has its display upright, as on the pedal, with the real status line. In tempo mode a time shows as BPM.
- DaisyFX v1.6.0 also makes the metronome and the tempo light work on the amp build, where the Delay and Mod Delay had neither.
- DaisyFX v1.6.0's built-in configuration has the reworked Fly and Mysterious. On a pedal that uses the built-in configuration, sounds saved from the old ones are kept but show as invalid after the update, and need setting up and saving again. Back up the sounds first.
- Tried by the owner on the stereo and amp builds, with the app run on a computer. Not yet tried on the tablet.

## v1.15.0

Works with DaisyFX v1.4.0 and v1.5.0 (protocol version 20), as v1.14.0 does; the pedal needs no update.

- Fly, in the library built into the app, is reworked. Its auto-wah was held fully open nearly all the time at normal playing levels; now it sweeps with each note:
  - Sens now sets how easily the wah opens: set it first, with your usual drive on. The old Sens, which set how far it opens, is now Range.
  - New control: Wah Peak, how sharp the wah is. It starts softer than before, with more of the dry signal beside it.
  - All six knobs are used: Wah Mix, Sens, Range, Sweep Hz, Echo Mix and Echo Fdbk. The echo is unchanged.
  - A very loud drive pedal in front can still hold the wah open: turn Sens or the pedal's level down.
- A Fly already on a pedal is not changed. To get the new one, add it from the library: it goes in beside the old one, under another key, so the old one's sounds still work. Sounds saved on the old chain do not fit the new one.
- In a chain's drawing, wires no longer run through the knob labels under a split or parallel block, and an empty side of a split says silent, not dry, when its level is fixed at 0.
- The new Fly was measured on a computer and its defaults chosen by the owner; its processor cost on a pedal has not been measured. The drawing was checked in a browser.

## v1.14.0

Works with DaisyFX v1.4.0 and v1.5.0 (protocol version 20).

- Mysterious, in the library built into the app, is reworked. Its auto-wah was shut nearly all the time at normal playing levels; now it closes on each pick and opens again:
  - A drive comes before the wah, and the delay before the flanger.
  - New controls: Drive, Sens (how easily the wah closes: set this first for your guitar), Octave (0 for a real 12-string) and Gate, which silences the wah's hiss when you stop playing. Down+ is gone.
  - It is louder than before, and needs the guitar in the left input.
- A Mysterious already on a pedal is not changed. To get the new one, add it from the library: it goes in beside the old one, under another key, so the old one's sounds still work. Sounds saved on the old chain do not fit the new one.
- The new chain was played by the owner on a pedal and measured on a computer; its processor cost on a pedal has not been confirmed.

## v1.13.0

Works with DaisyFX v1.4.0 and v1.5.0 (protocol version 20). The two new chains need DaisyFX v1.5.0: update the pedal in Settings and firmware to use them.

- Two new chains in the library built into the app, under Add chain from library, so they are there offline and without a refresh:
  - Wet/Dry/Wet: a dry centre with a slightly flat copy on the left and a slightly sharp one on the right, and a stereo reverb behind. For two amplifiers or headphones; with one output it sounds more like a chorus.
  - Exciter: new harmonics above the notes played, under the untouched guitar. It brings up hiss too, so turn its Amount or Drive down for a noisy guitar.
- DaisyFX v1.5.0 also adds two effects, Filter and Detune, and a Tone control for the delay. The app reads them from the pedal, so they needed no change here.
- Both chains were played on pedals: Wet/Dry/Wet on the stereo and amp builds, the Exciter on the amp build.

## v1.12.0

Works with DaisyFX v1.4.0 (protocol version 20), as v1.11.0 does; the pedal needs no update.

- Save a chain's drawing as an SVG picture, for a document, a web page or printing: Save the drawing, under the drawing in the chain editor and in How this chain is built on the Pedal tab. It is headed with the chain's name and laid out the same whatever the size of your screen. From the editor it has the knobs, starting values and processor costs; from the Pedal tab, the knobs only.
- The picture cannot be opened in the app again. To keep the chain itself, use Save as JSON beside it in the configuration.
- Tried in a browser with the demo pedal; the saved files were not opened in another program, and it was not tried on the tablet.

## v1.11.0

Works with DaisyFX v1.4.0 (protocol version 20), as v1.10.0 does; the pedal needs no update.

- The chain editor's drawing says more about each effect: the knobs that work it, the first parameter on its display with its value when the chain starts, and what it costs the processor. Anything the pedal has not described or measured is left out. The cost of the whole chain is under the drawing.
- Wires that carry stereo are double lines, and those that carry one channel, inside a split or on the amp build, are single.
- The pedal's knobs are in a strip under the drawing. Drag one onto a block, or select the block and click the knob, and choose what it works there: a parameter of the effect, a level of a parallel block or split, or a control that sets the block already. If the chain fixed the parameter, the new control starts at that value. A control already on the knob stays in the chain, on no knob.
- The drawing on the Pedal tab shows the knobs and the two kinds of wire too.
- Tried in a browser with the demo pedal, with a mouse and the keyboard; not by touch, with a screen reader or with a pedal.

## v1.10.0

Works with DaisyFX v1.4.0 (protocol version 20), as v1.9.0 does; the pedal needs no update.

- The chain editor shows the chain as a drawing of its signal path, laid out for you, and you build the chain in it. Drag an effect onto a wire to put it in series there, or onto the middle of a block, or just above or below it, to put it in parallel. Drop effects on a split's empty side to fill it. While you drag a block, the line under the drawing is a bin. An amber mark shows where a drop will go, and Undo reverses it.
- Without dragging: select a block, choose after it, before it or in parallel with it, and click an effect. Or use the keyboard: the arrow keys go about the drawing, and with Alt they move the selected block.
- A parallel block made in the drawing starts with its dry level at 0, so you hear only the effects in it. Turn it up in the block's settings to mix the dry signal in.
- A block that no longer does anything, such as a parallel block left with one branch and no dry signal, is taken away when you move or delete what was in it.
- The list of blocks and effects, with everything it did before, is in the List view section below the drawing.
- The same drawing, for looking at only, is in How this chain is built on the Pedal tab.
- Fixed: a control set to a parallel branch's gain or wet only setting could end up on another branch when branches were added, moved or removed. It now follows its branch, or goes with it, and the status line says so. If you have edited a chain like that in an earlier version, check what the control sets.
- Tried in a browser with the demo pedal, with a mouse, the keyboard and simulated touch; not on a touch screen, with a screen reader or with a pedal.

## v1.9.0

Needs DaisyFX v1.4.0, and works only with it (protocol version 20). With older firmware the app shows the firmware details and the log and offers the firmware update; everything else waits until the pedal is updated. Back up the sounds and the configuration before updating, with the version of the app you have.

- Split blocks: a chain can run different effects on its left and right channels, for example one to each of two amplifiers. In the chain editor, Add Split makes a block with a left and a right side. Fill each with effects, or leave one empty to keep it dry. Inside a split each side runs in mono, and a split cannot hold another.
- A split has a level for each side and can mix both sides to mono. Each can be fixed or put on a control.
- With only the left output plugged in, the pedal mixes both sides onto it. The amp build always mixes them.
- The editor's processor estimate counts effects inside a split at their mono cost, as the pedal measures it.
- A chain with a split is saved as chain file format 2, which older versions of the app cannot read. Other chains are saved as before.
- Messages about a browser that cannot connect now say where Browser support is: on the Log tab.
- Tried with a pedal on a computer, on both builds; not on a tablet.

## v1.8.0

Needs DaisyFX v1.2.0, and works only with it (protocol version 19). With older firmware the app shows the firmware details and the log and offers the firmware update; everything else waits until the pedal is updated. Back up the sounds before updating, with the version of the app you have.

- Settings can be changed while the pedal's settings menu is open. Changes go both ways at once, and the setting selected on the pedal is marked, as is one being changed there. In the tuner settings still cannot be changed.
- The demo pedal has the new settings menu: E1 selects a setting, its push starts and ends editing, and a new Turn E2 button changes it.
- The code for protocol versions 17 and 18 is gone.
- Tried with a pedal on a computer; not yet on a tablet.

## v1.7.1

- Browser support, on the Log tab, has a Connect with choice: Automatic, Web Serial or WebUSB, kept on this device. Changing it reloads the page; it cannot be changed while connected to a pedal.
- An Android tablet whose Chrome asks for desktop sites, and so calls itself Linux, is now recognised as Android, and Connect uses WebUSB on it.
- When opening the pedal over WebUSB fails, the message says which step failed and gives the browser's own words, instead of the general "Could not open the port".
- If the pedal's serial interface cannot be claimed on its own, the app claims the serial control interface first and tries again.
- None of this has yet been tried with a pedal on a tablet. Works with the same firmware as v1.7.0.

## v1.7.0

- On Android, Connect reaches the pedal over WebUSB: Chrome on Android says it has Web Serial but lists no USB device in it, so Connect found nothing. Choose port… reads Choose device… there, and lists only the pedal. On computers nothing changes: Connect uses Web Serial as before. Browser support, on the Log tab, says which the app uses. Not yet tried with a pedal on a tablet.
- Drop-down lists use the theme's colours, for a tablet where they showed empty in the light theme, and are wider on touch screens, to be easier to open by touch. Not yet confirmed on the tablet.
- Works with the same firmware as v1.6.0: nothing new is sent to the pedal.

## v1.6.0

- Switch a pedal between the stereo and amp builds from the firmware update. Every pedal runs either build: under Update, choose the other build under Build, then Check for updates or choose a file for that build. The confirmation says it switches the build, and that the sounds, configuration and settings are kept (each chain is measured again on the new build; the amp build's cab settings start from their defaults, and the stereo build drops them). Without that choice, a file for the other build is still refused, now saying how to switch.
- The demo pedal comes back after a simulated update, on the build written, rather than staying in update mode.
- Works with the same firmware as v1.5.1: nothing new is sent to the pedal.

## v1.5.1

- On a phone-width screen the page fits the screen again, so it is not zoomed out and dialogs such as Add chain from library are not cut off. Two things made it wider: the Log tab's count of new warnings and errors, whose text for screen readers sat outside the tab bar, and the configuration editor's buttons for each chain (Edit chain, Save as JSON, Duplicate, Delete), which now wrap onto a second row when there is no room.
- Works with the same firmware as v1.5.0: nothing sent to the pedal has changed.

## v1.5.0

Works with the same firmware as v1.4.0: nothing sent to the pedal has changed.

- Add chain from library has a choice of library. Refresh from DaisyChains fetches the latest chains from [DaisyChains](https://perspective-amplification.github.io/DaisyChains/) for the rest of the visit; the copy kept with the app is still used offline. Add library adds anyone's chain library by its address, remembered on this device, and Remove library takes it off the list.
- Add chain from address, beside Add chain from file, fetches a single chain file from a site and adds it as a file from disk is added.
- What the app fetches, and when: only when you pick a library, press Refresh or add a chain from its address, never on page load. Only JSON is fetched, over https (or http on localhost and 127.0.0.1, to try a library before publishing it), without cookies or credentials, never from a site a redirect leads to, and with size limits. A library's chain is used only if it matches the library's index. The site you fetch from sees your IP address, as any site you visit does.
- A library or chain file must be published on a site, such as GitHub Pages: raw file links are refused, as they are not served as JSON. DaisyChains' [library format](https://github.com/perspective-amplification/DaisyChains/blob/main/docs/design/library-format.md) says what a site needs.

## v1.4.0

Works with the same firmware as v1.3.0: nothing sent to the pedal has changed.

- Add chain from library, in the configuration editor, offers DaisyFX's standard chains (Fly, Mysterious, Parallel Delay, Sandman and Streets) from Perspective Amplification's chain library, [DaisyChains](https://perspective-amplification.github.io/DaisyChains/). The app carries its own copy, so it works offline and fetches nothing. Each chain shows its note, author, licence, the effects it uses and the DaisyFX version it needs. With a pedal connected, a chain is offered only if the pedal has those effects and that firmware, and otherwise says why not; without one, it can be added, noted as not checked.
- Chain files can carry credits and versions: `author`, `licence`, `format` and `requires`, as DaisyFX's chain file format now describes. The app reads them, keeps them with the chain when it saves, and shows the author and licence under the chain's name in the editor. Before, a chain file with any of these fields was refused. A chain file in a newer format is refused with a message to update the app.
- DaisyFX's standard chains are no longer in its `chains` folder: they are in DaisyChains, shared under CC BY 4.0.

## v1.3.0

For DaisyFX v1.1.0 (protocol version 18), and works as before with v1.0.0 (protocol version 17).

- With DaisyFX v1.1.0, the pedal keeps a configuration it has accepted. It checks a chain against the 85% processor limit only on the first startup after an upload; on later startups it leaves a chain out only at 92%, so a chain whose measurement moves a little from one startup to the next no longer makes the pedal drop the configuration. The Configuration tab's Limits and costs says so, from the pedal's own figures, and notes a running chain between the two levels as kept, and as one that would be left out if the configuration were uploaded again.
- With DaisyFX v1.0.0, the page says what it did before.

## v1.2.0

- Chains go into any configuration from a file. In the configuration editor, a chain's Save as JSON saves that chain alone, and Add chain from file puts a chain file into the configuration being edited, at the end, with a free key if its own is taken. DaisyFX's standard chains (Fly, Mysterious, Sandman, Streets and Parallel Delay, in its `chains` folder) are chain files like any other.
- A configuration file names no chain only by its key any more: every chain is written out in full, as DaisyFX now requires. A file that still does is refused, with a message saying to write the chain out. Before, the app filled such a chain in from the pedal's running configuration, which failed when the pedal had no chain by that key (uploading DaisyFX's `default.json` to a pedal running another configuration, for example). The app's own files always wrote every chain out, so none is affected.
- The configuration editor's estimate says that a chain at the pedal's 85% processor limit makes the pedal not use the configuration, as the checks do since v1.1.2.

## v1.1.2

- The configuration checks now say what happens when a chain may reach the pedal's 85% processor limit: the pedal leaves the chain out and then does not use the configuration at all, going back to the one it had. Before, they said only that the chain is left out. The warning at 70% says so too, and that a chain usually measures a little more than its parts.

## v1.1.1

- With 64 sounds, the most the pedal holds, the Sounds tab says the list is full and to delete a sound to add or duplicate one, beside the disabled Add sound button.

## v1.1.0

The page is on tabs, so less scrolling.

- Five tabs: Pedal (connecting, and the current sound with the pedal picture), Sounds, Configuration (with the configuration editor), Settings and firmware, and Log (with Browser support). The open tab is kept in the address, so a reload or a bookmark opens it.
- The tab bar stays in view while a tab scrolls, and shows the connection's state on every tab.
- The Log tab counts new warnings and errors while another tab is open.
- The configuration editor now replaces only the Configuration section, so the other tabs stay usable while it is open.
- Works with the same firmware as v1.0.0: nothing sent to the pedal has changed.

## v1.0.0

The first release with a version of its own, alongside DaisyFX v1.0.0.

- Works with DaisyFX from v1.0.0 (protocol version 17), and with later firmware as far as this version knows it. A firmware that needs a newer app says so, and the page offers only the firmware details, the log and firmware update. Firmware before v1.0.0 can be connected to and updated, nothing more.
- Connect to a pedal over USB in Chrome or Edge, or try the demo pedal without one.
- See and edit the current sound's parameters, including a chain's inner parameters, with a picture of the pedal's knobs and display that follows it, scrolling rows included.
- Play, save, organise, back up and restore sounds.
- Change the pedal's settings.
- Download and upload the configuration, and edit it: chains, controls on knobs, Suggest controls, and sounds.
- Update the firmware from the release site or a file, and recover a pedal left in update mode.
- Install the app and use it offline.
- Reads every sound backup and configuration file format it has written from this version on. Sound backups and configuration JSON files now say which app wrote them.
