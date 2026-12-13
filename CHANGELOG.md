# Changelog

DaisyControl's releases, newest first. Each section is the release's notes on GitHub: the release workflow refuses a tag without one (`tools/release.js`). Write the section before tagging.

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
