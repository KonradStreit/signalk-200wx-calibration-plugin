"use strict"

// Forked from mairas/signalk-dst800-calibration-plugin, adapted to set
// Airmar WeatherStation (PB200 / 1x0WX / 200WX / 220WX family) mounting
// offsets over NMEA 2000, via PGN 126720 Proprietary ID 32
// ("Attitude Offsets"), sent as a Command Group Function (PGN 126208).
//
// Reference: Airmar PB200 WeatherStation User Manual, PGN 126720-32
// "Proprietary: Attitude Offsets" (the PB200/1x0WX/200WX family share the
// same NMEA 2000 command protocol).
//
//   Field 1: Manufacturer Code   = 135 (Airmar)
//   Field 2: Reserved bits       (not set explicitly)
//   Field 3: Industry Group      = 4 (Marine Industry)
//   Field 4: Proprietary ID      = 32 (0x20, Attitude Offsets)
//   Field 5: Azimuth offset      int16, resolution 0.0001 rad, range -pi..+pi
//   Field 6: Pitch offset        int16, resolution 0.0001 rad, range -pi/4..+pi/4
//   Field 7: Roll offset         int16, resolution 0.0001 rad (assumed by
//                                 pattern with field 6 - verify against the
//                                 acknowledge/read-back response on your unit
//                                 before relying on it)

function paddb(n, p, c) {
  // supports negative integers up to 32 bits via two's complement wraparound
  const pad_char = typeof c !== 'undefined' ? c : '0';
  const pad = new Array(1 + p).join(pad_char);
  return (pad + (Math.round(n) >>> 0).toString(16)).slice(-pad.length);
}

function uint16le(n) {
  const pad = paddb(n, 4)
  return pad.slice(2, 4) + "," + pad.slice(0, 2)
}

const OFFSET_RESOLUTION_RAD = 0.0001

function degToOffsetUnits(deg) {
  const rad = (deg * Math.PI) / 180
  return Math.round(rad / OFFSET_RESOLUTION_RAD)
}

function offsetUnitsToDeg(units) {
  const rad = units * OFFSET_RESOLUTION_RAD
  return (rad * 180) / Math.PI
}

module.exports = function (app) {
  let plugin = {};
  let n2kCallback = undefined
  let config = undefined

  plugin.id = 'signalk-200wx-calibration-plugin';
  plugin.name = 'Airmar 200WX / WeatherStation calibration settings';
  plugin.description =
    'Set mounting offset (azimuth/pitch/roll) calibration values on an ' +
    'Airmar WeatherStation (PB200, 1x0WX, 200WX, 220WX family) over NMEA 2000.';

  // ---- PGN 65287 Proprietary: Access Level ----
  // Airmar's proprietary PGNs in the 126720 family appear to require this
  // "unlock" command first, or the device rejects reads/writes to them
  // outright (seen as an Acknowledge with pgnErrorCode "Not supported").
  // This mirrors setDST800AccessLevel() from the original DST800 plugin -
  // same Manufacturer Code and seed value, since this looks like a generic
  // Airmar mechanism rather than something specific to the DST800.

  function setAccessLevel(dst) {
    const pgn = 126208
    const prio = 3
    const now = (new Date()).toISOString()
    const msg = `${now},${prio},${pgn},00,${dst},00`
      + ",01"              // Function Code: Command
      + ",07,ff,00"        // Commanded PGN: 65287 - Proprietary: Access Level
      + ",f8"              // Priority: leave unchanged
      + ",05"              // Number of parameter pairs
      + ",01,87,00"        // Parameter 1: Manufacturer Code = 135 (Airmar)
      + ",03,04"           // Parameter 3: Industry Code = 4 (Marine Industry)
      + ",04,01"           // Parameter 4: Format Code = 1
      + ",05,01"           // Parameter 5: Access Level = 1
      + ",07,78,56,34,12"  // Parameter 7: Seed = 0x12345678

    app.debug("Setting Access Level to 1")
    app.debug(`raw message: ${msg}`)
    app.emit('nmea2000out', msg)
  }

  // ---- PGN 65410 Proprietary: Internal Device Temperature and Supply Voltage ----
  // Reference: Airmar PB200 WeatherStation User Manual, PGN 65410 (0xFF82).
  // Field layout (confirmed from Airmar documentation):
  //   Field 5: Internal Device Temperature - uint16, resolution 0.01 K, range 0-655.32 K
  //   Field 6: Supply Voltage              - int16,  resolution 0.01 V, range +/-327.64 V
  // This PGN only responds to a Request Group Function (126208) with fields 1
  // and 3 (Manufacturer Code, Industry Group) specified - it does NOT respond
  // to a plain ISO Request (PGN 059904).

  function requestSupplyVoltageTemp(dst) {
    const pgn = 126208
    const prio = 3
    const now = (new Date()).toISOString()
    const msg = `${now},${prio},${pgn},00,${dst},00`
      + ",00"           // Function Code: Request
      + ",82,ff,00"     // Requested PGN: 65410 (0xFF82, little-endian 3 bytes)
      + ",ff,ff,ff,ff"  // Transmission interval: immediate/no change
      + ",ff,ff"        // Transmission interval offset: immediate/no change
      + ",02"           // Number of parameter pairs
      + ",01,87,00"     // Parameter 1: Manufacturer Code = 135 (Airmar)
      + ",03,04"        // Parameter 3: Industry Code = 4 (Marine Industry)

    app.debug("Requesting internal device temperature and supply voltage")
    app.debug(`raw message: ${msg}`)
    app.emit('nmea2000out', msg)
  }

  function kelvinRawToC(raw) {
    // raw is uint16 in units of 0.01 K
    return (raw * 0.01) - 273.15
  }

  // ---- PGN 130944 Proprietary: POST (Power-On Self-Test) ----
  // Reference: this PGN is documented by name/number in the Airmar
  // PB200/DST family manuals, alongside 65410 in the same section, using the
  // same Request Group Function mechanism (fields 1 and 3 specified). The
  // detailed fault-code bit layout for this specific PGN was NOT available
  // in the public documentation consulted while writing this plugin - the
  // request below should get you a raw response, but the field-by-field
  // meaning of the returned fault/status bits is not confirmed. Treat the
  // logged output as raw data to cross-reference against Airmar's own
  // documentation (or their support) rather than a validated decode.

  function requestPOST(dst) {
    const pgn = 126208
    const prio = 3
    const now = (new Date()).toISOString()
    const msg = `${now},${prio},${pgn},00,${dst},00`
      + ",00"           // Function Code: Request
      + ",80,ff,01"     // Requested PGN: 130944 (0x1FF80, little-endian 3 bytes)
      + ",ff,ff,ff,ff"  // Transmission interval: immediate/no change
      + ",ff,ff"        // Transmission interval offset: immediate/no change
      + ",02"           // Number of parameter pairs
      + ",01,87,00"     // Parameter 1: Manufacturer Code = 135 (Airmar)
      + ",03,04"        // Parameter 3: Industry Code = 4 (Marine Industry)

    app.debug("Requesting Power-On Self-Test (POST) results")
    app.debug("Note: the detailed field layout for this PGN is unconfirmed - inspect the raw response manually")
    app.debug(`raw message: ${msg}`)
    app.emit('nmea2000out', msg)
  }

  // ---- PGN 126720-32 Proprietary: Attitude Offsets ----

  function requestAttitudeOffsets(dst) {
    const pgn = 126208
    const prio = 3
    const now = (new Date()).toISOString()
    const msg = `${now},${prio},${pgn},00,${dst},00`
      + ",00"           // Function Code: Request
      + ",00,ef,01"     // Requested PGN: 126720 (0x1EF00, little-endian 3 bytes)
      + ",ff,ff,ff,ff"  // Transmission interval: no change
      + ",ff,ff"        // Transmission interval offset: no change
      + ",03"           // Number of parameter pairs
      + ",01,87,00"     // Parameter 1: Manufacturer Code = 135 (Airmar)
      + ",03,04"        // Parameter 3: Industry Code = 4 (Marine Industry)
      + ",04,20"        // Parameter 4: Proprietary ID = 32 (0x20, Attitude Offsets)

    app.debug("Requesting attitude offsets from device", dst)
    app.debug(`raw message: ${msg}`)
    app.emit('nmea2000out', msg)
  }

  function setAttitudeOffsets(dst, azimuthDeg, pitchDeg, rollDeg) {
    const pgn = 126208
    const prio = 3
    const now = (new Date()).toISOString()

    const azimuthUnits = degToOffsetUnits(azimuthDeg)
    const pitchUnits = degToOffsetUnits(pitchDeg)
    const rollUnits = degToOffsetUnits(rollDeg)

    const msg = `${now},${prio},${pgn},00,${dst},00`
      + ",01"            // Function Code: Command
      + ",00,ef,01"      // Commanded PGN: 126720
      + ",f8"            // Priority: leave unchanged
      + ",06"            // Number of parameter pairs
      + ",01,87,00"      // Parameter 1: Manufacturer Code = 135 (Airmar)
      + ",03,04"         // Parameter 3: Industry Code = 4 (Marine Industry)
      + ",04,20"         // Parameter 4: Proprietary ID = 32 (Attitude Offsets)
      + ",05," + uint16le(azimuthUnits)  // Parameter 5: Azimuth offset
      + ",06," + uint16le(pitchUnits)    // Parameter 6: Pitch offset
      + ",07," + uint16le(rollUnits)     // Parameter 7: Roll offset (verify)

    app.debug(`Setting attitude offsets: azimuth=${azimuthDeg}deg pitch=${pitchDeg}deg roll=${rollDeg}deg`)
    app.debug(`raw message: ${msg}`)
    app.emit('nmea2000out', msg)
  }

  plugin.start = async function (options, restartPlugin) {
    app.debug('200WX calibration plugin started');
    config = options

    n2kCallback = (msg) => {
      try {
        let fields = msg['fields']
        if (!fields) return

        if (msg.pgn == 126208
          && fields['Function Code'] == "Acknowledge"
          && fields['PGN'] == 126720) {
          app.debug(`Acknowledge Group Function (Attitude Offsets): ${JSON.stringify(msg, null, 2)}`)
        }
        else if (msg.pgn == 126208
          && fields['Function Code'] == "Acknowledge"
          && fields['PGN'] == 65287) {
          app.debug(`Acknowledge Group Function (Access Level): ${JSON.stringify(msg, null, 2)}`)
        }
        else if (msg.pgn == 65410) {
          // Proprietary: Internal Device Temperature and Supply Voltage.
          // Log raw fields always, and additionally try a couple of likely
          // canboat field-name spellings so a decoded reading shows up if
          // canboat's dictionary recognizes this PGN. If neither name
          // matches, the raw JSON above still has everything needed - the
          // Temperature field is 0.01 K units, Supply Voltage is 0.01 V
          // units (see comments above requestSupplyVoltageTemp).
          app.debug(`PGN65410 (Temp/Voltage) response: ${JSON.stringify(msg, null, 2)}`)
          const tempRaw = fields['Internal Device Temperature'] ?? fields['Temperature']
          const voltRaw = fields['Supply Voltage'] ?? fields['Voltage']
          if (typeof tempRaw !== 'undefined') {
            app.debug(`Decoded internal temperature: approx ${kelvinRawToC(tempRaw).toFixed(1)} deg C (raw ${tempRaw})`)
          }
          if (typeof voltRaw !== 'undefined') {
            app.debug(`Decoded supply voltage: ${voltRaw} (check units - may already be in volts if canboat decoded it, or raw 0.01V units if not)`)
          }
        }
        else if (msg.pgn == 130944) {
          // Proprietary: POST (Power-On Self-Test). Field layout not
          // confirmed from public docs - log raw only, see comment above
          // requestPOST().
          app.debug(`PGN130944 (POST) raw response - field layout unconfirmed, inspect manually: ${JSON.stringify(msg, null, 2)}`)
        }
        else if (msg.pgn == 126720
          && (fields['Manufacturer Code'] == 'Airmar' || fields['Manufacturer Code'] == 135)) {
          // canboat's PGN dictionary may not have a named decode for
          // Proprietary ID 32 (Attitude Offsets), since it's a less common
          // variant than the DST800's speed/depth/temperature PIDs. Log the
          // raw fields and inspect manually the first few times to confirm
          // the byte layout - particularly which field is Roll offset.
          app.debug(`PGN126720 response: ${JSON.stringify(msg, null, 2)}`)
        }
      } catch (e) {
        console.error(e)
      }
    }

    app.on("N2KAnalyzerOut", n2kCallback)

    if (options.attitude_offsets && options.attitude_offsets.request_value) {
      if (typeof options.instance === 'undefined') {
        console.error("NMEA 2000 device address is not defined")
      } else {
        setAccessLevel(options.instance)
        // give the device a moment to process the unlock before the next command
        await new Promise(r => setTimeout(r, 1000));
        requestAttitudeOffsets(options.instance)
        options.attitude_offsets.request_value = false
        app.savePluginOptions(options, () => { app.debug('200WX plugin options saved') });
      }
    }

    if (options.attitude_offsets && options.attitude_offsets.set_value) {
      if (typeof options.instance === 'undefined') {
        console.error("NMEA 2000 device address is not defined")
      } else {
        setAccessLevel(options.instance)
        // give the device a moment to process the unlock before the next command
        await new Promise(r => setTimeout(r, 1000));
        setAttitudeOffsets(
          options.instance,
          options.attitude_offsets.azimuth_deg || 0,
          options.attitude_offsets.pitch_deg || 0,
          options.attitude_offsets.roll_deg || 0
        )
        options.attitude_offsets.set_value = false
        app.savePluginOptions(options, () => { app.debug('200WX plugin options saved') });
      }
    }

    if (options.diagnostics && options.diagnostics.request_temp_voltage) {
      if (typeof options.instance === 'undefined') {
        console.error("NMEA 2000 device address is not defined")
      } else {
        requestSupplyVoltageTemp(options.instance)
        options.diagnostics.request_temp_voltage = false
        app.savePluginOptions(options, () => { app.debug('200WX plugin options saved') });
      }
    }

    if (options.diagnostics && options.diagnostics.request_post) {
      if (typeof options.instance === 'undefined') {
        console.error("NMEA 2000 device address is not defined")
      } else {
        requestPOST(options.instance)
        options.diagnostics.request_post = false
        app.savePluginOptions(options, () => { app.debug('200WX plugin options saved') });
      }
    }
  };

  plugin.stop = function () {
    if (n2kCallback) {
      app.removeListener("N2KAnalyzerOut", n2kCallback)
      n2kCallback = undefined
    }
    app.debug('200WX calibration plugin stopped');
  };

  plugin.schema = () => ({
    title: "Airmar 200WX / WeatherStation calibration settings",
    type: "object",
    required: ["instance"],
    properties: {
      instance: {
        title: "NMEA 2000 Device Address",
        description: "The NMEA 2000 address of your 200WX WeatherStation (see Signal K's Data Browser or your N2K network list).",
        type: "number"
      },
      attitude_offsets: {
        title: "Attitude offsets",
        type: "object",
        description: "Azimuth (heading/wind mounting), pitch, and roll offsets, in degrees. This form does not reflect the currently stored value - use 'Request current offsets' and check the server log to read it back.",
        properties: {
          request_value: {
            title: "Request current offsets from the device (check server log for the response)",
            type: "boolean",
            default: false
          },
          set_value: {
            title: "Store the offsets below on the device",
            type: "boolean",
            default: false
          },
          azimuth_deg: {
            title: "Azimuth offset (degrees)",
            description: "Positive = sensor rotated clockwise (toward starboard) relative to the bow.",
            type: "number",
            default: 0
          },
          pitch_deg: {
            title: "Pitch offset (degrees)",
            description: "Positive = sensor tilted forward toward the bow.",
            type: "number",
            default: 0
          },
          roll_deg: {
            title: "Roll offset (degrees)",
            description: "Positive = sensor tilted toward the port side. Field number unconfirmed - verify with a request/response round trip before trusting this.",
            type: "number",
            default: 0
          }
        }
      },
      diagnostics: {
        title: "Diagnostics",
        type: "object",
        description: "Read-only health checks. These are plain requests (no access-level unlock needed) so they're safe to run at any time.",
        properties: {
          request_temp_voltage: {
            title: "Request internal temperature and supply voltage (PGN 65410)",
            description: "How to read the response in the server log, under the line starting 'PGN65410 (Temp/Voltage) response'. If a decoded 'Decoded internal temperature' / 'Decoded supply voltage' line also appears, use that directly. Otherwise, find 'Internal Device Temperature' in the raw JSON: it's a raw integer in units of 0.01 Kelvin - subtract 27315 from the raw value and divide by 100 to get degrees Celsius (e.g. raw 29815 -> (29815-27315)/100 = 25.0 C). Find 'Supply Voltage': it's a raw integer in units of 0.01 V - divide by 100 to get volts (e.g. raw 1205 -> 12.05 V). A supply voltage noticeably below 12V, or a temperature far outside normal ambient range, points to a wiring/power problem rather than a calibration or software issue.",
            type: "boolean",
            default: false
          },
          request_post: {
            title: "Request Power-On Self-Test results (PGN 130944)",
            description: "How to read the response: look for the line starting 'PGN130944 (POST) raw response' in the server log. IMPORTANT: the detailed bit/field layout of this PGN's fault codes was not available in the public Airmar documentation used to build this plugin, so there is no automatic decode - you'll see the raw JSON only. If the fields are unlabeled (e.g. just numbered byte values rather than named fields like 'Compass Status'), canboat's own PGN dictionary doesn't recognize this PGN either, and you'd need Airmar's internal POST field spec (available from Airmar support) to interpret it further. Still useful for a quick 'did anything change' comparison between two captures, or for sending to Airmar support alongside a support request.",
            type: "boolean",
            default: false
          }
        }
      }
    }
  });

  return plugin;
};
