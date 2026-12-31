require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const app = require('./app');
const db = require('./config/database');
const { applyMigrations } = require('./config/migrations');
const network = require('./modules/network/service');
const guestService = require('./modules/network/guest-service');
const dnsServer = require('./modules/dns/server');
const { createGuestApp } = require('./guest-app');
const { autoConfigureGuestUrl } = require('./services/roomqr');
const demandPricing = require('./services/demand-pricing');
const pkg = require('../package.json');

// An unexpected error in one request must not close the window on a staff
// computer. Register the guard before anything else can throw.
require('./crash-guard').install();

// Start diagnostics early so startup crashes and early errors can enroll and
// send before the HTTP listener exists. Later bootstrap calls enrich contact
// details and probes without starting a second set of timers.
try {
  require('./services/diagnostics/agent').start({});
} catch (err) { /* diagnostics are optional */ }

// One default port everywhere (app, LAN settings, QR URLs, Docker, .env.example).
// The LAN module stores 5056 as the staff port, so a fallback of 5000 here made
// a fresh checkout listen somewhere the documentation never mentions.
const DEFAULT_PORT = Number(process.env.PORT) || 5056;
const RUNTIME_FILE = path.join(__dirname, '..', 'data', 'runtime.json');

async function startWithPortFallback(app, requestedPort) {
  const firstPort = Number(requestedPort) > 0 ? Number(requestedPort) : DEFAULT_PORT;
  let lastError = null;
  // A source checkout or another PMS installation may already own the default
  // port. Keep the installed app usable by trying the next few private ports
  // instead of failing before the window opens.
  for (let port = firstPort; port < firstPort + 10; port += 1) {
    try {
      const started = await network.start(app, port);
      if (port !== firstPort) {
        console.warn(`Port ${firstPort} is already in use; starting Nexuzy PMS on port ${port}.`);
      }
      return started;
    } catch (err) {
      lastError = err;
      if (err.code !== 'EADDRINUSE') throw err;
    }
  }
  throw lastError || new Error(`No free port found between ${firstPort} and ${firstPort + 9}.`);
}

async function bootstrap() {
  try {
    console.log('Starting Nexuzy PMS Server...');

    // 1. Ensure schema exists, then apply additive migrations for an existing
    //    hotel database. No destructive statements run here.
    // Creating 54 tables on every start is a needless wait on an installation
    // that is already set up. The file is applied once, and again only when the
    // packaged schema actually changed, so an upgrade still adds new tables.
    const schemaPath = path.join(__dirname, 'db', 'schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    const schemaHash = crypto.createHash('sha256').update(schemaSql).digest('hex');
    let appliedSchemaHash = null;
    try {
      const row = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'schema_sql_sha256'");
      appliedSchemaHash = row ? row.setting_value : null;
    } catch (err) {
      // A first install has no system_settings table yet.
    }
    const writeSchema = async () => {
      await db.exec(schemaSql);
      await db.run(
        `INSERT INTO system_settings (setting_key, setting_value) VALUES ('schema_sql_sha256', ?)
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = CURRENT_TIMESTAMP`,
        [schemaHash]
      );
    };
    if (appliedSchemaHash !== schemaHash) {
      try {
        await writeSchema();
      } catch (err) {
        // Secondary start path: a damaged or unreadable database file must not
        // stop the hotel from opening the PMS. The old file is kept next to the
        // database, and a new one is built from schema.sql.
        // Only a file that is not a readable SQLite database is moved aside.
        // A temporary lock, a busy file or a permission problem keeps the
        // existing hotel database exactly where it is and stops the start.
        if (!/not a database|malformed|disk image|SQLITE_CORRUPT|database disk image is malformed/i.test(err.message)) throw err;
        const kept = await db.recoverBrokenFile();
        console.error(`Database could not be set up (${err.message}). The old file is kept as ${kept}. A new database is being created.`);
        await writeSchema();
      }
    }
    await applyMigrations();
    // Refresh the query planner statistics once, so list screens and reports
    // pick the new indexes without waiting for SQLite to learn the data shape.
    await db.optimize();
    // Demand-based pricing runs inside this same process. It is harmless when
    // no hotel has turned it on, and it never needs the internet.
    demandPricing.start();

    // 2. Check if property is initialized
    const prop = await db.get('SELECT name, code, email, phone, city, country FROM properties LIMIT 1');
    const lanConfig = await network.getConfig(true);
    const requestedPort = Number(process.env.PORT || lanConfig.staff_port || lanConfig.port || DEFAULT_PORT);

    const started = await startWithPortFallback(app, requestedPort);

    // The guest portal is a separate listener so guest devices never reach the
    // staff application. Its failure must not stop the PMS itself.
    let guestStarted = null;
    if (!lanConfig.enabled) {
      // Local Network sharing is off: no guest listener is opened, so the room
      // portal cannot be reached from another device. The PMS itself keeps
      // working on this computer.
      network.setGuestRuntime({ running: false, port: null, error: 'Local Network access is disabled.' });
      console.log('  Guest portal not started: Local Network access is disabled.');
    } else try {
      guestStarted = await guestService.start(createGuestApp(), lanConfig.guest_port || 3030);
      network.setGuestRuntime({ running: true, port: guestStarted.port, error: null });
      // The listener moves to the next free port when the configured one is
      // busy. Save the port it really owns, otherwise Settings, the DNS records
      // and printed QR codes keep describing a port nothing is listening on.
      if (Number(lanConfig.guest_port) !== Number(guestStarted.port)) {
        const configuredPort = Number(lanConfig.guest_port);
        await network.saveConfig({ guest_port: guestStarted.port });
        lanConfig.guest_port = guestStarted.port;
        console.warn(`Guest portal port ${configuredPort} is in use; the guest portal now runs on ${guestStarted.port} and that port was saved.`);
      }
    } catch (err) {
      network.setGuestRuntime({ running: false, port: null, error: err.message });
      console.error(`Guest portal could not start on port ${lanConfig.guest_port || 3030}: ${err.message}`);
    }
    // 3. Built-in DNS server. A conflict on port 53 (or a missing Windows
    //    privilege) must never stop the PMS or the guest portal.
    let dnsStarted = null;
    try {
      dnsStarted = await dnsServer.start();
    } catch (err) {
      console.error(`Built-in DNS did not start: ${err.message}`);
    }
    const status = await network.status();

    // 4. Optional outbound Nexuzy Booking website synchronisation. It is inert
    //    until an administrator enables it in Settings → Integrations, and it
    //    only ever makes outbound HTTPS calls to the hotel's own website.
    try {
      require('./services/website-sync').start();
    } catch (err) {
      console.warn(`Website synchronisation did not start: ${err.message}`);
    }

    // Background jobs: work that must survive a restart and be retried. Handlers
    // are registered first so a job left pending by the previous run is runnable.
    try {
      require('./services/job-handlers');
      require('./services/jobs').start();
    } catch (err) {
      console.warn(`Background jobs did not start: ${err.message}`);
    }

    // Without GST records auto-delete 20 minutes after checkout when the
    // property enables it in Settings. The service checks the switch itself.
    try {
      require('./services/without-gst-cleanup').start();
    } catch (err) {
      console.warn(`Without GST cleanup did not start: ${err.message}`);
    }

    // Keep the saved guest portal address in step with this computer's live
    // private IP and the guest port, so no QR poster is ever printed for a
    // stale address or for the staff port.
    let guestUrlConfig = { updated: 0, target: null };
    try {
      guestUrlConfig = await autoConfigureGuestUrl();
      if (guestUrlConfig.updated) {
        console.log(`  Guest portal address auto-configured: ${guestUrlConfig.target}`);
      }
    } catch (err) {
      console.warn(`Guest portal address auto-config skipped: ${err.message}`);
    }

    // A changed DHCP lease, an unplugged Ethernet cable or a newly selected
    // Wi-Fi/Ethernet adapter must never leave DNS records, staff URLs and room
    // QR codes describing an address this computer no longer owns.
    try {
      const lanConfig = await network.getConfig(true);
      const desiredIp = status.primary_address;
      // A saved Wi-Fi/Ethernet choice can outlive the network it pointed at (an
      // unplugged cable or an "Unidentified network" with no gateway). Clear it
      // so staff URLs, DNS records and room QR codes follow the live adapter.
      if (lanConfig.preferred_interface) {
        const chosen = (status.addresses || []).find(item => item.interface === lanConfig.preferred_interface);
        if (!chosen) {
          const stale = lanConfig.preferred_interface;
          await network.saveConfig({ preferred_interface: '' });
          lanConfig.preferred_interface = '';
          console.warn(`  Adapter ${stale} is gone; using ${desiredIp || 'the detected network'}.`);
        } else if (!chosen.has_gateway) {
          // Kept on purpose: a second router or switch cabled to this computer.
          // Its devices reach this address directly, so the choice must survive
          // a restart or every QR code falls back to the other network.
          console.log(`  Using ${chosen.interface} (${chosen.address}) without a default gateway (second router/switch).`);
        }
      }
      if (desiredIp && (lanConfig.server_ip !== desiredIp || lanConfig.dns_server_ip !== desiredIp)) {
        await network.saveConfig({ server_ip: desiredIp, dns_server_ip: desiredIp });
        try {
          await require('./modules/dns/store').setDefaultARecords(desiredIp);
        } catch (dnsErr) { /* DNS may be disabled */ }
        await autoConfigureGuestUrl();
        console.log(`  LAN address synchronized: ${desiredIp}`);
      }
    } catch (err) {
      console.warn(`LAN address synchronization skipped: ${err.message}`);
    }

    // Automatic network workflow: the hotel changes nothing by hand. Every half
    // minute the app follows the live Wi-Fi/Ethernet address. If the computer
    // moves to Ethernet-only, back to Wi-Fi, or gets a new router lease, the
    // saved server IP, DNS records and guest QR base follow it by themselves.
    const lanFollowTimer = setInterval(async () => {
      try {
        const config = await network.getConfig(true);
        if (!config.enabled) return;
        const live = await network.status();
        const wanted = live.primary_address;
        if (!wanted) return;
        if (config.server_ip !== wanted || config.dns_server_ip !== wanted) {
          await network.saveConfig({ server_ip: wanted, dns_server_ip: wanted });
          try {
            await require('./modules/dns/store').setDefaultARecords(wanted);
          } catch (dnsErr) { /* DNS may be disabled */ }
          console.log(`  LAN address followed the live network: ${wanted}`);
        }
        await autoConfigureGuestUrl();
      } catch (err) {
        // A network check must never stop hotel work.
      }
    }, 30000);
    if (lanFollowTimer.unref) lanFollowTimer.unref();

    // A fresh install must never need a manual firewall step. When Windows
    // Firewall has no rule for the node.exe this PMS runs or its ports, ask for
    // Administrator once and create them; a wrong rule for another node.exe is
    // exactly what leaves every phone blocked while the host still works.
    try {
      const ensured = await network.ensureFirewall([
        status.staff_port || status.port,
        status.guest_port_live || status.guest_port
      ]);
      if (ensured.attempted && ensured.result) {
        console.log('  Windows Firewall opened for this runtime (Administrator prompt approved).');
      } else if (ensured.error) {
        console.warn(`  Windows Firewall still needs the one-click repair: ${ensured.error}`);
      }
    } catch (err) {
      console.warn(`  Windows Firewall check skipped: ${err.message}`);
    }

    fs.mkdirSync(path.dirname(RUNTIME_FILE), { recursive: true });
    // The local address must use the scheme the listener really serves. With
    // HTTPS on, an http:// local_url made the launcher health check fail (TLS
    // on an http URL) and every click started another server copy.
    const localScheme = started.https ? 'https' : 'http';
    fs.writeFileSync(RUNTIME_FILE, JSON.stringify({
      port: started.port,
      local_url: `${localScheme}://localhost:${started.port}`,
      https: Boolean(started.https),
      lan_url: status.lan_url,
      lan_enabled: status.enabled,
      staff_hostname: status.staff_hostname,
      guest_hostname: status.guest_hostname,
      staff_url: status.staff_url,
      staff_lan_url: status.staff_lan_url,
      guest_port: guestStarted ? guestStarted.port : lanConfig.guest_port,
      guest_url: status.guest_url,
      guest_lan_url: status.guest_lan_url,
      dns_port: dnsStarted ? dnsStarted.port : null,
      dns_running: Boolean(dnsStarted && dnsStarted.running),
      dns_error: dnsStarted ? dnsStarted.last_error : null,
      version: pkg.version,
      started_at: new Date().toISOString(),
      pid: process.pid
    }, null, 2));

    console.log('=======================================================');
    console.log(`  Nexuzy PMS v${pkg.version} is running`);
    console.log(`  Local:  ${localScheme}://localhost:${started.port}`);
    console.log(`  Staff:  ${status.staff_url}`);
    if (status.staff_lan_url) console.log(`  Staff (any router): ${status.staff_lan_url}`);
    if (guestStarted) console.log(`  Guest:  http://${status.guest_hostname}:${guestStarted.port}`);
    if (status.guest_lan_url) console.log(`  Guest (any router): ${status.guest_lan_url}`);
    if (dnsStarted && dnsStarted.running) {
      console.log(`  DNS:    ${dnsStarted.listen ? dnsStarted.listen.address : '0.0.0.0'}:${dnsStarted.port} (UDP + TCP)`);
    } else if (dnsStarted && dnsStarted.last_error) {
      console.log(`  DNS:    not running — ${dnsStarted.last_error}`);
    }
    if (status.enabled) {
      console.log(`  LAN:    ${status.lan_url}`);
      console.log(`  LAN mode is ON. Private-network devices can sign in.`);
      if (status.security_mode === 'http_demo') {
        console.log(`  WARNING: plain HTTP — use only on a trusted private network.`);
      }
      console.log(`  If phones cannot connect, run enable-lan-firewall.bat as Administrator.`);
    } else {
      console.log(`  LAN mode is OFF. Only this computer can connect.`);
      console.log(`  Enable it under Settings > Local Network.`);
    }
    console.log(`  API Base: ${localScheme}://localhost:${started.port}/api/v1`);
    if (prop) {
      console.log(`  Active Property: ${prop.name} (${prop.code})`);
    } else {
      console.log(`  Status: FIRST-TIME SETUP REQUIRED`);
      console.log(`  Open ${localScheme}://localhost:${started.port} to configure your hotel`);
    }
    console.log('=======================================================');

    // 4b. Pre-integrated technical diagnostics. No hotel setting is needed; the
    //     agent stays idle and keeps a local queue while offline. Failures here
    //     must never affect hotel operations.
    try {
      const diagnostics = require('./services/diagnostics/agent');
      diagnostics.start({
        hotelName: prop ? prop.name : null,
        hotelCode: prop ? prop.code : null,
        hotelEmail: prop ? prop.email : null,
        hotelPhone: prop ? prop.phone : null,
        hotelCity: prop ? prop.city : null,
        hotelCountry: prop ? prop.country : null,
        contactProbe: async () => {
          try {
            const row = await db.get('SELECT name, code, email, phone, city, country FROM properties LIMIT 1');
            return row ? {
              hotelName: row.name, hotelCode: row.code, hotelEmail: row.email, hotelPhone: row.phone,
              hotelCity: row.city, hotelCountry: row.country
            } : null;
          } catch (err) { return null; }
        },
        healthProbe: async () => {
          try { await db.get('SELECT 1 AS ok'); return true; } catch (err) { return false; }
        }
      });
    } catch (err) {
      console.warn(`Diagnostics agent did not start: ${err.message}`);
    }

    // 4c. Optional Nexuzy PMS Cloud outbound agent. It is inert until the
    //     hotel enables cloud in Settings → Nexuzy PMS Cloud.
    try {
      const cloudAgent = require('./services/cloud/agent');
      cloudAgent.start({}).catch((err) => console.warn(`Nexuzy PMS Cloud agent did not start: ${err.message}`));
    } catch (err) {
      console.warn(`Nexuzy PMS Cloud agent did not start: ${err.message}`);
    }

    // 5. Update checks. The screen shows "update available" as soon as GitHub
    //    has a newer release; an update nobody installed for 14 days is then
    //    installed automatically when GitHub can be reached. No failure here
    //    is allowed to affect hotel operations.
    try {
      require('./modules/system/routes').startAutoUpdater();
    } catch (err) {
      console.warn(`Automatic update checks did not start: ${err.message}`);
    }

    const shutdown = async (signal) => {
      console.log(`\n${signal} received. Shutting down Nexuzy PMS...`);
      try {
        // The listeners are owned by the network/guest-service modules; closing
        // the DB after them ensures in-flight writes finish first.
        clearInterval(lanFollowTimer);
        try { require('./services/cloud/agent').stop(); } catch (cloudErr) { /* optional */ }
        await dnsServer.stop();
        await guestService.stop();
        await network.stop();
        await db.close();
        fs.rmSync(RUNTIME_FILE, { force: true });
      } catch (err) {
        console.error('Shutdown warning:', err.message);
      }
      process.exit(0);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (err) {
    try {
      const diagnostics = require('./services/diagnostics/agent');
      const report = diagnostics.finalReport('startup', err).catch(() => false);
      await Promise.race([report, new Promise(resolve => setTimeout(resolve, 3500))]);
    } catch (agentErr) { /* ignore */ }
    if (err.code === 'EADDRINUSE') {
      console.error(`Fatal: port ${process.env.PORT || DEFAULT_PORT} is already in use.`);
      console.error('Close the other program, or set a different port in Settings > Local Network (data is preserved).');
    } else {
      console.error('Fatal initialization error:', err);
    }
    process.exit(1);
  }
}

bootstrap();
