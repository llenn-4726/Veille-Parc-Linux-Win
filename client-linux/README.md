# Veille-Parc client for Linux

*[Version française](README.fr.md)*

The agent reads the PC's resources and sends a report to the admin application every 5 seconds. It does not collect files, processes or passwords. It does not look for other devices.

## Setup and launch

1. On the admin computer, start Veille-Parc and sign in. In **Pair a client**, note the admin IP address, copy the pairing code and note the **check code** of the encrypted reports (16 characters, such as `3A9F C271 0B5E D418`).
2. On the Linux client computer, unzip the ZIP file.
3. Run `./veille-parc-client`. The program installs itself in `~/.local/bin`, then a window asks for the admin IPv4 address, the pairing code and the check code. The window is in French when the Linux session is in French, in English otherwise.
4. Click **Save and start**. The setup window closes; the reporting agent starts separately in the background and sends measurements every 5 seconds.

The agent is added to the Linux session startup (`~/.config/autostart/veille-parc-client.desktop`): it resumes after a reboot without asking for setup again. To change the address or the code, run `~/.local/bin/veille-parc-client --configure`. To stop the agent temporarily, end "veille-parc-client" in the System Monitor; to disable its automatic start, delete the `.desktop` file above. After 15 seconds without a report, the PC shows as offline in the dashboard.

Only one agent runs per session: starting the client again while it is running does not create a duplicate. A new configuration (`--configure`) is applied by the running agent at the next report, without a restart. The `client.conf` file, which contains the pairing code, is readable only by the user.

## Network security

Reports go over HTTPS to TCP port 38742 of the admin computer, with the pairing code. The console uses its own certificate, which the client pins:

- With the **check code**, the client accepts only a certificate whose SHA-256 fingerprint starts with it, so the pairing code is never sent to another computer.
- Without it, the client trusts the first certificate it receives (as SSH does).
- Either way, the full fingerprint is then saved in `client.conf`. A different certificate later stops the reports with an error instead of sending them elsewhere. If the console was reinstalled, run `--configure` again with its new check code.

A console older than 0.4 has no HTTPS reports: as long as the client has no check code and has never seen a certificate, it falls back to plain HTTP on port 38741. Plain HTTP is not encrypted. The console can refuse it (**Pair a client → Refuse reports over plain HTTP**). Allow ports 38741 and 38742 only from the trusted local network, never from the Internet.

This binary is built for Linux x86_64 and uses GTK 3 for its setup form. The source code and its Cargo manifest are in `source/`.
