# Changelog

DaisyControl's releases, newest first. Each section is the release's notes on GitHub: the release workflow refuses a tag without one (`tools/release.js`). Write the section before tagging.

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
