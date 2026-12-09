# Reference documents

Index of third-party documents used while working on DaisyControl. The documents themselves are not committed; keep local PDF copies here if you need them; `*.pdf` in this folder is ignored by git.

| Document | Source | Used for |
| --- | --- | --- |
| Web Serial API | https://wicg.github.io/serial/ | Serial link to the pedal |
| WebUSB API | https://wicg.github.io/webusb/ | Firmware update (DFU) |
| DfuSe application note AN3156 (STMicroelectronics) | https://www.st.com | Format of the STM32 DFU memory map the update code reads |

The control protocol is not listed here: it is the project's own interface contract, kept in DaisyFX ([docs/protocol.md](https://github.com/perspective-amplification/DaisyFX/blob/main/docs/protocol.md)).
