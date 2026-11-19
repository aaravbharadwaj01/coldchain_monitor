/*
 * =====================================================================
 * ColdChain Monitor — Reference Backend API (Node.js + Express + MySQL)
 * ---------------------------------------------------------------------
 * This is a REFERENCE implementation showing exactly which SQL query
 * belongs behind every "🔌 INTEGRATION POINT" comment in the front-end
 * (assets/js/mockData.js, login/login.js, and every page's inline
 * comments). Wire this up to a running MySQL instance loaded with
 * backend/database/schema.sql, then point the front-end fetch() calls
 * at these routes.
 *
 * Install:  npm install express mysql2 bcrypt jsonwebtoken cors
 * Run:      node server.js
 * =====================================================================
 */
require("dotenv").config();

const express = require("express");
const mysql = require("mysql2/promise");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json());

const JWT_SECRET = process.env.JWT_SECRET || "change-me";

const pool = mysql.createPool({
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "coldchain_monitor",
    waitForConnections: true,
    connectionLimit: 10
});

console.log("DB pool created");

// =====================================================================
// AUTH  (used by login/login.js)
// =====================================================================
app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const [rows] = await pool.query("SELECT * FROM users WHERE email = ?", [email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Invalid credentials" });
    }
    const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: "8h" });
    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role, phone: user.phone }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Look up security question by email (forgot-password step 1)
app.post("/api/auth/security-question", async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: "Email is required" });

    const [rows] = await pool.query(
      "SELECT id, security_question FROM users WHERE email = ?",
      [email.trim().toLowerCase()]
    );
    const user = rows[0];
    if (!user || !user.security_question) {
      return res.status(404).json({ error: "No account found for this email, or security question not set." });
    }
    res.json({ userId: user.id, securityQuestion: user.security_question });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Verify security answer (forgot-password step 2). On success returns a short-lived reset token.
app.post("/api/auth/verify-security-answer", async (req, res) => {
  try {
    const { email, answer } = req.body;
    if (!email || !answer) {
      return res.status(400).json({ error: "Email and answer are required" });
    }

    const [rows] = await pool.query(
      "SELECT id, security_answer, name, email, role FROM users WHERE email = ?",
      [email.trim().toLowerCase()]
    );
    const user = rows[0];
    if (!user) {
      return res.status(404).json({ error: "No account found for this email." });
    }

    const stored = (user.security_answer || "").trim().toLowerCase();
    const given = String(answer).trim().toLowerCase();
    if (!stored || stored !== given) {
      return res.status(401).json({ error: "Incorrect security answer." });
    }

    const resetToken = jwt.sign(
      { id: user.id, purpose: "password-reset" },
      JWT_SECRET,
      { expiresIn: "15m" }
    );

    res.json({
      ok: true,
      resetToken,
      user: { id: user.id, name: user.name, email: user.email, role: user.role }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Reset password after successful security-question verification
app.post("/api/auth/reset-password", async (req, res) => {
  try {
    const { resetToken, newPassword } = req.body;
    if (!resetToken || !newPassword) {
      return res.status(400).json({ error: "resetToken and newPassword are required" });
    }
    if (String(newPassword).length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }

    let payload;
    try {
      payload = jwt.verify(resetToken, JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ error: "Reset session expired. Please try again." });
    }
    if (payload.purpose !== "password-reset") {
      return res.status(401).json({ error: "Invalid reset token" });
    }

    const newHash = await bcrypt.hash(newPassword, 10);
    await pool.query("UPDATE users SET password_hash = ? WHERE id = ?", [newHash, payload.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// VEHICLES  (used by vehicles/vehicles.html + dashboard)
// =====================================================================
app.get("/api/vehicles", async (req, res) => {
  try {
    // Join each vehicle with its most recent sensor_readings row so the
    // front-end can show live temperature/humidity/status per vehicle.
    const [rows] = await pool.query(`
      SELECT v.id, v.plate_number AS plate, v.route, d.name AS driver,
             sr.temperature, sr.humidity, sr.recorded_at AS lastUpdated,
             CASE WHEN sr.recorded_at >= NOW() - INTERVAL 10 MINUTE
                  THEN 'Online' ELSE 'Offline' END AS status
      FROM vehicles v
      LEFT JOIN drivers d ON d.id = v.driver_id
      LEFT JOIN sensor_readings sr ON sr.id = (
        SELECT id FROM sensor_readings
        WHERE vehicle_id = v.id ORDER BY recorded_at DESC LIMIT 1
      )
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/vehicles", async (req, res) => {
  try {
    const { plate, route, driverId, deviceId } = req.body;
    const [result] = await pool.query(
      "INSERT INTO vehicles (plate_number, route, driver_id, device_id) VALUES (?, ?, ?, ?)",
      [plate, route, driverId, deviceId]
    );
    res.status(201).json({ id: result.insertId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/vehicles/:id", async (req, res) => {
  try {
    await pool.query("DELETE FROM vehicles WHERE id = ?", [req.params.id]);
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// SENSOR DATA  (POSTed by the ESP32 — see backend/esp32/esp32_coldchain.ino)
// =====================================================================
app.post("/api/sensor-data", async (req, res) => {

    try {

        const {
            device_id,
            temperature,
            humidity,
            door_open
        } = req.body;

        const [vehicleRows] = await pool.query(
            "SELECT id FROM vehicles WHERE device_id=?",
            [device_id]
        );

        let vehicleId;
        if (vehicleRows.length > 0) {
            vehicleId = vehicleRows[0].id;
        } else if (device_id === "ESP32-CC-001") {
            // Provision this known sensor on its first upload so the user
            // does not need to register it through the Vehicles page.
            const [result] = await pool.query(
                "INSERT INTO vehicles (plate_number, route, device_id) VALUES (?, ?, ?)",
                [device_id, "ESP32 Sensor", device_id]
            );
            vehicleId = result.insertId;
        } else {
            return res.status(404).json({
                error: "Unknown device"
            });
        }

        await pool.query(
            `INSERT INTO sensor_readings
            (vehicle_id, temperature, humidity, door_open)
            VALUES (?, ?, ?, ?)`,
            [vehicleId, temperature, humidity, door_open]
        );

        const [[threshold]] = await pool.query(
            `SELECT *
             FROM thresholds
             WHERE vehicle_id=? OR vehicle_id IS NULL
             ORDER BY vehicle_id DESC
             LIMIT 1`,
            [vehicleId]
        );

        if (!threshold) {
            return res.json({
                ok: true
            });
        }

        // Temperature High
        if (temperature > threshold.max_temperature) {

            await insertAlert(
                vehicleId,
                "Temperature High",
                `Temperature reached ${temperature}°C`,
                "High"
            );

        } else {

            await resolveAlert(vehicleId, "Temperature High");

        }

        // Temperature Low
        if (temperature < threshold.min_temperature) {

            await insertAlert(
                vehicleId,
                "Temperature Low",
                `Temperature dropped to ${temperature}°C`,
                "High"
            );

        } else {

            await resolveAlert(vehicleId, "Temperature Low");

        }

        // Humidity High
        if (humidity > threshold.max_humidity) {

            await insertAlert(
                vehicleId,
                "Humidity High",
                `Humidity reached ${humidity}%`,
                "Medium"
            );

        } else {

            await resolveAlert(vehicleId, "Humidity High");

        }

        res.status(201).json({
            success: true
        });

    }

    catch (err) {

        console.error(err);

        res.status(500).json({
            error: err.message
        });

    }

 });

async function insertAlert(vehicleId, type, message, severity) {

    const [existing] = await pool.query(
        `SELECT id
         FROM alerts
         WHERE vehicle_id = ?
         AND alert_type = ?
         AND status='Active'
         LIMIT 1`,
        [vehicleId, type]
    );

 // if (existing.length > 0) return;

    await pool.query(
        `INSERT INTO alerts
        (vehicle_id, alert_type, message, severity, status)
        VALUES (?, ?, ?, ?, 'Active')`,
        [vehicleId, type, message, severity]
    );
}

async function resolveAlert(vehicleId, type) {

    await pool.query(
        `UPDATE alerts
         SET status='Resolved',
             resolved_at=NOW()
         WHERE vehicle_id=?
         AND alert_type=?
         AND status='Active'`,
        [vehicleId, type]
    );

}

app.get("/api/latest", async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT temperature,
                   humidity,
                   door_open,
                   recorded_at
            FROM sensor_readings
            ORDER BY recorded_at DESC
            LIMIT 1
        `);

        if (rows.length === 0) {
            return res.status(404).json({
                error: "No sensor data found"
            });
        }

        res.json(rows[0]);

    } catch (err) {
        console.error(err);
        res.status(500).json({
            error: err.message
        });
    }
});

app.get("/api/sensor-data/recent", async (req, res) => {
  try {
    // Used by assets/js/live-chart.js for the dashboard "Live Overview" chart
    const minutes = parseInt(req.query.minutes) || 60;
    const [rows] = await pool.query(
      `SELECT vehicle_id, temperature, humidity, recorded_at
       FROM sensor_readings
       WHERE recorded_at >= NOW() - INTERVAL ? MINUTE
       ORDER BY recorded_at ASC`,
      [minutes]
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// ALERTS  (used by alerts/alerts.html + dashboard "Recent Alerts")
// =====================================================================
app.get("/api/alerts", async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT a.id, a.created_at AS time, v.plate_number AS vehicle,
             a.alert_type AS type, a.message, a.severity, a.status
      FROM alerts a
      JOIN vehicles v ON v.id = a.vehicle_id
      ORDER BY a.created_at DESC
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// REPORTS  (used by reports/reports.html)
// =====================================================================
app.get("/api/reports", async (req, res) => {
  try {
    const { vehicle, from, to } = req.query;
    const [rows] = await pool.query(`
      SELECT v.plate_number AS vehicle,
             ROUND(AVG(sr.temperature),1) AS avgTemp,
             ROUND(AVG(sr.humidity),0)    AS avgHumidity,
             ROUND(MIN(sr.temperature),1) AS minTemp,
             ROUND(MAX(sr.temperature),1) AS maxTemp,
             (SELECT COUNT(*) FROM alerts al WHERE al.vehicle_id = v.id
                AND al.created_at BETWEEN ? AND ?) AS totalAlerts
      FROM vehicles v
      JOIN sensor_readings sr ON sr.vehicle_id = v.id
      WHERE sr.recorded_at BETWEEN ? AND ?
        AND (? = 'All Vehicles' OR v.plate_number = ?)
      GROUP BY v.id
    `, [from, to, from, to, vehicle, vehicle]);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// ANALYTICS SUMMARY  (used by analytics/analytics.html + dashboard cards)
// =====================================================================
app.get("/api/analytics/summary", async (req, res) => {
  try {
    const [[summary]] = await pool.query(`
      SELECT ROUND(AVG(temperature),1) AS avgTemp,
             ROUND(AVG(humidity),0)    AS avgHumidity
      FROM sensor_readings
      WHERE recorded_at >= NOW() - INTERVAL 7 DAY
    `);
    const [[alertCount]] = await pool.query(`
      SELECT COUNT(*) AS totalAlerts FROM alerts
      WHERE created_at >= NOW() - INTERVAL 7 DAY
    `);
    res.json({ ...summary, ...alertCount });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// DRIVERS  (used by drivers/drivers.html)
// =====================================================================
app.get("/api/drivers", async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT d.id, d.name, d.phone, d.license_no AS license, d.status,
             v.plate_number AS vehicle
      FROM drivers d
      LEFT JOIN vehicles v ON v.driver_id = d.id
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Create a driver, optionally assigning them to an existing vehicle
// (vehicles.driver_id is the FK, so "assigning" means updating that row).
app.post("/api/drivers", async (req, res) => {
  try {
    const { name, phone, license, status, vehicleId } = req.body;
    if (!name) {
      return res.status(400).json({ error: "Driver name is required" });
    }

    const [result] = await pool.query(
      "INSERT INTO drivers (name, phone, license_no, status) VALUES (?, ?, ?, ?)",
      [name, phone || null, license || null, status || "Off Duty"]
    );

    const driverId = result.insertId;

    if (vehicleId) {
      await pool.query("UPDATE vehicles SET driver_id = ? WHERE id = ?", [driverId, vehicleId]);
    }

    res.status(201).json({ id: driverId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/drivers/:id", async (req, res) => {
  try {
    // Unlink from any vehicle first so the FK doesn't block the delete.
    await pool.query("UPDATE vehicles SET driver_id = NULL WHERE driver_id = ?", [req.params.id]);
    await pool.query("DELETE FROM drivers WHERE id = ?", [req.params.id]);
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// MAINTENANCE  (used by maintenance/maintenance.html)
// =====================================================================
app.get("/api/maintenance", async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT m.id, v.plate_number AS vehicle, m.task, m.due_date AS dueDate, m.status
      FROM maintenance_logs m
      JOIN vehicles v ON v.id = m.vehicle_id
      ORDER BY m.due_date ASC
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/maintenance", async (req, res) => {
  try {
    const { vehicleId, task, dueDate, status } = req.body;
    if (!vehicleId || !task || !dueDate) {
      return res.status(400).json({ error: "vehicleId, task and dueDate are required" });
    }

    const [result] = await pool.query(
      "INSERT INTO maintenance_logs (vehicle_id, task, due_date, status) VALUES (?, ?, ?, ?)",
      [vehicleId, task, dueDate, status || "Upcoming"]
    );

    res.status(201).json({ id: result.insertId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/maintenance/:id", async (req, res) => {
  try {
    await pool.query("DELETE FROM maintenance_logs WHERE id = ?", [req.params.id]);
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// SETTINGS  (used by settings/settings.html)
// =====================================================================
app.get("/api/settings/general", async (req, res) => {
  try {
    const [[settings]] = await pool.query("SELECT * FROM app_settings WHERE id = 1");
    res.json(settings);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/settings/general", async (req, res) => {
  try {
    const { companyName, timezone } = req.body;
    await pool.query(
      `UPDATE app_settings
       SET company_name = ?,
           update_interval_sec = 60,
           timezone = ?
       WHERE id = 1`,
      [companyName, timezone]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/settings/thresholds", async (req, res) => {
  try {
    const { vehicleId, minTemperature, maxTemperature, maxHumidity, offlineTimeoutMins } = req.body;
    await pool.query(
      `UPDATE thresholds SET min_temperature = ?, max_temperature = ?,
       max_humidity = ?, offline_timeout_mins = ?
       WHERE vehicle_id ${vehicleId ? "= ?" : "IS NULL"}`,
      vehicleId
        ? [minTemperature, maxTemperature, maxHumidity, offlineTimeoutMins, vehicleId]
        : [minTemperature, maxTemperature, maxHumidity, offlineTimeoutMins]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =====================================================================
// PROFILE  (used by profile/profile.html)
// =====================================================================
app.put("/api/profile", async (req, res) => {
  try {
    const { userId, name, email, phone } = req.body; // userId from decoded JWT in real app
    await pool.query(
      "UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?",
      [name, email, phone, userId]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/profile/change-password", async (req, res) => {
  try {
    const { userId, email, currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: "Current and new password are required" });
    }
    if (String(newPassword).length < 6) {
      return res.status(400).json({ error: "New password must be at least 6 characters" });
    }

    let user;
    if (userId) {
      const [[row]] = await pool.query("SELECT * FROM users WHERE id = ?", [userId]);
      user = row;
    } else if (email) {
      const [[row]] = await pool.query("SELECT * FROM users WHERE email = ?", [email.trim().toLowerCase()]);
      user = row;
    }

    if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
      return res.status(401).json({ error: "Current password incorrect" });
    }
    const newHash = await bcrypt.hash(newPassword, 10);
    await pool.query("UPDATE users SET password_hash = ? WHERE id = ?", [newHash, user.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 6060;
app.listen(PORT, () => console.log(`ColdChain Monitor API listening on port ${PORT}`));
