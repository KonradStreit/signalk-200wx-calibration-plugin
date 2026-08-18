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
          app.debug(`Acknowledge Group Function: ${JSON.stringify(msg, null, 2)}`)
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
        requestAttitudeOffsets(options.instance)
        options.attitude_offsets.request_value = false
        app.savePluginOptions(options, () => { app.debug('200WX plugin options saved') });
      }
    }

    if (options.attitude_offsets && options.attitude_offsets.set_value) {
      if (typeof options.instance === 'undefined') {
        console.error("NMEA 2000 device address is not defined")
      } else {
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
      }
    }
  });

  return plugin;
};
