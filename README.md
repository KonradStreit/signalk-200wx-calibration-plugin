# signalk-200wx-calibration-plugin

Forked from [mairas/signalk-dst800-calibration-plugin](https://github.com/mairas/signalk-dst800-calibration-plugin),
adapted to set mounting offset calibration values on an Airmar WeatherStation
(PB200 / 100WX / 110WX / 120WX / 150WX / 200WX / 220WX family) over NMEA 2000,
instead of DST800 triducer calibration.

## What this does

Airmar's WeatherStation units store an "Attitude Offsets" record
(`PGN 126720`, Proprietary ID `32`) containing Azimuth, Pitch, and Roll
offset angles, used to correct for the sensor not being mounted perfectly
parallel to the vessel's centerline. WeatherCaster sets this over NMEA 0183
or NMEA 2000; this plugin sets it directly over NMEA 2000 via a
`PGN 126208` Command Group Function, using the same mechanism WeatherCaster
itself uses under the hood.

Source: Airmar PB200 WeatherStation User Manual, section on
`PGN 126720-32 Proprietary: Attitude Offsets`. The 200WX/220WX share the
same command protocol as the PB200 for this PGN.

## IMPORTANT - read before using

- **This has not been tested against a live 200WX.** The Azimuth (field 5)
  and Pitch (field 6) field numbers are taken directly from Airmar's
  documentation. The Roll offset field number (7) is *inferred by pattern*,
  not confirmed from the manual excerpt available at write time. Do a
  request/response round trip (see below) and sanity-check the reported
  values before trusting a `set_value` write.
- **Find your device's NMEA 2000 address first.** Look it up in Signal K's
  Data Browser, or via `candump`/`n2kd` traffic, or in an MFD's network
  device list. This is the `instance` field in the plugin config - get it
  wrong and you'll either get no response or (much less likely, since the
  message is addressed) affect the wrong device.
- **Read before you write.** Use "Request current offsets from the device"
  first and check the Signal K server log (`app.debug` output) for the raw
  `PGN126720 response`. Note the current byte values before you overwrite
  anything, so you have something to restore if needed.
- Angles in the plugin UI are entered in **degrees**; they're converted to
  the device's native 0.0001 radian resolution internally.

## Installation on OpenPlotter / Signal K

1. On your Raspberry Pi (OpenPlotter), open a terminal and go to the Signal
   K plugin directory:
   ```
   cd ~/.signalk/node_modules
   ```
2. Clone your fork there directly (see the step-by-step guide for the fork
   workflow), or copy this folder in manually:
   ```
   git clone https://github.com/<your-username>/signalk-200wx-calibration-plugin.git
   cd signalk-200wx-calibration-plugin
   npm install
   ```
3. Restart the Signal K server (via OpenPlotter's Signal K settings page,
   or `sudo systemctl restart signalk`).
4. In the Signal K admin UI, go to **Server > Plugin Config**, find
   "Airmar 200WX / WeatherStation calibration settings", enable it, and set
   the NMEA 2000 Device Address.
5. Tick **Request current offsets from the device**, save, then check the
   server log (**Server > Server Log**, or `journalctl -u signalk -f`) for
   a line containing `PGN126720 response`.
6. Once you've confirmed the response layout, fill in the desired offsets
   in degrees, tick **Store the offsets below on the device**, and save.
7. Request the offsets again to confirm the new values took effect.
