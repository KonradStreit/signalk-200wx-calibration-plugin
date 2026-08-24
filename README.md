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

It also adds two read-only diagnostic requests that don't need the
access-level unlock:

- **PGN 65410 - Internal Device Temperature and Supply Voltage.** Confirmed
  field layout from Airmar's documentation: Internal Device Temperature is
  a raw uint16 in units of 0.01 Kelvin, Supply Voltage is a raw int16 in
  units of 0.01 Volts. The plugin logs a decoded Celsius/Volts line when it
  can find the fields under their expected names, and always logs the raw
  JSON as a fallback. A supply voltage well below 12V is a strong sign of a
  wiring/power problem rather than anything calibration-related.
- **PGN 130944 - Proprietary: POST** (Power-On Self-Test). The PGN number
  and name are documented by Airmar, but the detailed bit-level fault-code
  layout was not available in the public manuals consulted while building
  this plugin. The plugin logs the raw response only - useful for spotting
  changes between two captures, or for sharing with Airmar support, but
  there's no automatic interpretation of what any given bit means.

Source: Airmar PB200 WeatherStation User Manual, sections on
`PGN 126720-32 Proprietary: Attitude Offsets`, `PGN 65410 Proprietary:
Internal Device Temperature and Supply Voltage`, and `PGN 130944 Proprietary:
POST`. The 200WX/220WX share the same command protocol as the PB200 for
these PGNs.

## IMPORTANT - read before using

- **This has not been tested against a live 200WX** for the POST request
  specifically - the temperature/voltage and attitude-offset paths have
  been confirmed working. The Azimuth (field 5) and Pitch (field 6) field
  numbers for Attitude Offsets are taken directly from Airmar's
  documentation; the Roll offset field number (7) was inferred by pattern
  and should be double-checked against your unit's response.
- Both diagnostic requests require the device's NMEA 2000 address (the
  `instance` field), same as the attitude offset controls. They do **not**
  require the access-level unlock, unlike Attitude Offsets.
- Angles in the plugin UI are entered in **degrees**; they're converted to
  the device's native 0.0001 radian resolution internally.

## Interpreting responses

All responses are logged via `app.debug`, visible in the Signal K server
log (Server > Server Log in the admin UI, or `journalctl -u signalk -f`
on the Pi).

- **Attitude Offsets acknowledge**: look for `pgnErrorCode: "Acknowledge"`
  in the logged JSON - that means success. `"Not supported"` means the
  device rejected the whole PGN (check the access-level unlock went
  through first).
- **Temperature/Voltage**: look for the `PGN65410` log line. If a
  `Decoded internal temperature` / `Decoded supply voltage` line also
  appears, use that. Otherwise convert manually from the raw JSON:
  `celsius = (raw_temperature * 0.01) - 273.15`, `volts = raw_voltage * 0.01`.
- **POST**: look for the `PGN130944` log line. This is raw and
  unconfirmed - there's no automatic interpretation built in.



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
