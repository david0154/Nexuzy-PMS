// Settings → Nexuzy PMS Cloud and Guest Portal → Branding UI.

function cloudSetValue(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value === undefined || value === null ? '' : value;
}

function cloudSetChecked(id, value) {
  const el = document.getElementById(id);
  if (el) el.checked = Boolean(value);
}

function renderCloudStatus(status) {
  const data = status || {};
  const badge = document.getElementById('cloud-status-badge');
  const detail = document.getElementById('cloud-status-detail');
  const clientsHost = document.getElementById('cloud-active-clients');
  const effective = data.status || (data.enabled ? 'connecting' : 'disabled');
  if (badge) {
    badge.textContent = String(effective).replace(/_/g, ' ');
    badge.className = 'px-2.5 py-1 rounded-lg text-[11px] font-bold border ' + (
      effective === 'connected'
        ? 'border-emerald-600 bg-emerald-950/40 text-emerald-300'
        : ['error', 'revoked', 'suspended'].includes(effective)
          ? 'border-rose-700 bg-rose-950/40 text-rose-300'
          : 'border-slate-700 bg-slate-800 text-slate-300'
    );
  }
  if (detail) {
    const lines = [];
    lines.push(`Status: ${String(effective).replace(/_/g, ' ')}`);
    if (data.connection_id) lines.push(`Hotel connection: ${data.connection_id}`);
    if (data.device_id) lines.push(`Device: ${data.device_id}`);
    lines.push(data.has_enrollment_secret ? 'Enrollment secret: saved' : 'Enrollment secret: not saved');
    lines.push(data.has_device_credentials ? 'Device credentials: saved' : 'Device credentials: not enrolled yet');
    if (data.guest_base_url) lines.push(`Guest portal address: ${data.guest_base_url}`);
    if (data.last_heartbeat) lines.push(`Last heartbeat: ${String(data.last_heartbeat).slice(0, 19).replace('T', ' ')}`);
    if (data.last_error) lines.push(`Last error: ${data.last_error}`);
    detail.textContent = lines.join(' · ');
  }
  if (clientsHost) {
    const clients = Array.isArray(data.active_clients) ? data.active_clients : [];
    clientsHost.textContent = clients.length
      ? `Active remote clients: ${clients.map(c => `${c.display_name || c.username || 'Staff'} (${c.role || 'staff'})`).join(', ')}`
      : 'Active remote clients: none';
  }
}

async function loadCloudSettings() {
  try {
    const data = await api('/cloud');
    const cfg = data.config || data.status || {};
    cloudSetValue('cloud-url', cfg.cloud_url || 'https://apipms.nexuzy.in');
    cloudSetValue('cloud-connection-id', cfg.connection_id || '');
    cloudSetValue('cloud-enrollment-secret', '');
    cloudSetChecked('cloud-enabled', cfg.enabled);
    cloudSetChecked('cloud-remote-staff', cfg.remote_staff_enabled);
    cloudSetChecked('cloud-internet-qr', cfg.internet_room_qr_enabled);
    renderCloudStatus(data.status || cfg);
  } catch (err) {
    const detail = document.getElementById('cloud-status-detail');
    if (detail) detail.textContent = `Cloud settings could not load: ${err.message}`;
  }
  try {
    const settings = await api('/settings');
    const p = settings.property || {};
    cloudSetValue('guest-brand-tagline', p.guest_brand_tagline || '');
    cloudSetValue('guest-brand-primary', p.guest_brand_primary_color || '#0f766e');
    cloudSetValue('guest-brand-accent', p.guest_brand_accent_color || '#f59e0b');
    cloudSetValue('guest-brand-banner', p.guest_brand_banner_url || '');
    const preview = document.getElementById('guest-brand-logo-preview');
    if (preview) preview.src = p.logo_url || '/logo.png';
  } catch (err) { /* branding fields stay as they are */ }
}

async function handleSaveCloudSettings(event) {
  event.preventDefault();
  const payload = {
    cloud_url: document.getElementById('cloud-url').value.trim(),
    connection_id: document.getElementById('cloud-connection-id').value.trim(),
    enabled: document.getElementById('cloud-enabled').checked,
    remote_staff_enabled: document.getElementById('cloud-remote-staff').checked,
    internet_room_qr_enabled: document.getElementById('cloud-internet-qr').checked
  };
  const secret = document.getElementById('cloud-enrollment-secret').value.trim();
  if (secret) payload.enrollment_secret = secret;
  try {
    const res = await api('/cloud', { method: 'PATCH', body: JSON.stringify(payload) });
    renderCloudStatus(res.status || res.config);
    document.getElementById('cloud-enrollment-secret').value = '';
    alert('Cloud settings saved. Use Connect to enroll this hotel or reconnect.');
  } catch (err) {
    alert(err.message);
  }
}

async function cloudAction(action, button) {
  if (button) button.disabled = true;
  try {
    const res = await api(`/cloud/${action}`, { method: 'POST', body: JSON.stringify({}) });
    renderCloudStatus(res.status || res.config);
    alert(res.message || 'Done.');
  } catch (err) {
    alert(err.message);
  } finally {
    if (button) button.disabled = false;
    loadCloudSettings();
  }
}

async function cloudTestConnection() {
  try {
    const res = await api('/cloud/test', { method: 'POST', body: JSON.stringify({}) });
    renderCloudStatus(res.status);
    const result = res.result || {};
    alert(result.authenticated
      ? 'Cloud connection test passed. This hotel device is authenticated.'
      : (result.message || 'Cloud is reachable. Save the connection details and click Connect to enroll this hotel.'));
  } catch (err) {
    alert(`Connection test failed: ${err.message}`);
  }
}

async function handleSaveGuestBranding(event) {
  event.preventDefault();
  try {
    await api('/settings/property', {
      method: 'PATCH',
      body: JSON.stringify({
        guest_brand_tagline: document.getElementById('guest-brand-tagline').value.trim(),
        guest_brand_primary_color: document.getElementById('guest-brand-primary').value.trim() || '#0f766e',
        guest_brand_accent_color: document.getElementById('guest-brand-accent').value.trim() || '#f59e0b',
        guest_brand_banner_url: document.getElementById('guest-brand-banner').value.trim()
      })
    });
    alert('Guest Portal branding saved.');
    loadCloudSettings();
  } catch (err) {
    alert(err.message);
  }
}

// Configuring cloud turns on remote staff access and Internet Room QR by
// default. Reflect that in the form right away; staff can still uncheck them
// after the connection is saved.
document.addEventListener('change', (event) => {
  if (!event.target || event.target.id !== 'cloud-enabled') return;
  if (event.target.checked) {
    cloudSetChecked('cloud-remote-staff', true);
    cloudSetChecked('cloud-internet-qr', true);
    const detail = document.getElementById('cloud-status-detail');
    if (detail) detail.textContent = 'Remote staff access and Internet Room QR turn on automatically when cloud is configured. You can switch either off later.';
  }
});

// Keep the guest branding logo preview in step with the hotel logo upload.
document.addEventListener('change', (event) => {
  if (!event.target || event.target.id !== 'hotel-logo-input') return;
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  try {
    const reader = new FileReader();
    reader.onload = () => {
      const preview = document.getElementById('guest-brand-logo-preview');
      if (preview && typeof reader.result === 'string') preview.src = reader.result;
    };
    reader.readAsDataURL(file);
  } catch (err) { /* preview is optional */ }
});
