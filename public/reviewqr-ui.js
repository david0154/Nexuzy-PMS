// Nexuzy PMS — Guest review QR management.
// The QR is generated automatically when the booking website is connected.
// Reviews are stored on the website and fetched here for staff to read.

let reviewQrState = { data: null, imageUrl: null };

function reviewQrEsc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function reviewSourceLabel(source) {
  if (source === 'pms_qr') return 'Front desk QR';
  if (source === 'room_qr') return 'Room QR';
  if (source === 'website_booking') return 'Website booking';
  return 'Website';
}

async function reviewQrAuthorizedBlob(path) {
  const token = localStorage.getItem('nexuzy_token');
  const res = await fetch(`${API_BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (res.status === 401) {
    if (typeof handleLogout === 'function') handleLogout();
    throw new Error('Session expired. Please sign in again.');
  }
  if (!res.ok) {
    let message = 'The review QR could not be created.';
    try {
      const data = await res.json();
      if (data.error) message = data.error;
    } catch (err) { /* response was not JSON */ }
    throw new Error(message);
  }
  return res.blob();
}

function renderReviewQrReviews(reviews) {
  const tbody = document.getElementById('tbody-review-qr-reviews');
  if (!tbody) return;
  const rows = Array.isArray(reviews) ? reviews : [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="px-4 py-6 text-center text-slate-500">No guest reviews yet. Reviews from the website and room QR appear here.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(review => {
    const ratingValue = review.rating === null || review.rating === undefined || review.rating === '' ? null : Math.max(1, Math.min(5, Number(review.rating)));
    const rating = ratingValue === null
      ? '<span class="text-slate-500">Not rated</span>'
      : `<span class="text-amber-300 font-bold tracking-wide" aria-label="${ratingValue} out of 5 stars">${'★'.repeat(ratingValue)}<span class="text-slate-600">${'★'.repeat(5 - ratingValue)}</span></span> <span class="text-slate-400">${ratingValue}/5</span>`;
    const status = String(review.status || 'pending').toLowerCase();
    const tone = status === 'approved' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : (status === 'rejected' ? 'bg-slate-700/40 text-slate-400 border-slate-600' : 'bg-amber-500/15 text-amber-300 border-amber-500/30');
    const when = review.review_created_at ? String(review.review_created_at).slice(0, 10) : '';
    return `<tr class="hover:bg-slate-800/40 align-top">
      <td class="px-4 py-3">
        <div class="font-bold text-white">${reviewQrEsc(review.guest_name || 'Guest')}</div>
        ${review.room_number ? `<div class="text-[10px] text-slate-400">Room ${reviewQrEsc(review.room_number)}</div>` : ''}
        ${review.guest_email ? `<div class="text-[10px] text-slate-500">${reviewQrEsc(review.guest_email)}</div>` : ''}
        ${when ? `<div class="text-[10px] text-slate-500">${reviewQrEsc(when)}</div>` : ''}
      </td>
      <td class="px-4 py-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">${reviewQrEsc(reviewSourceLabel(review.source))}</span></td>
      <td class="px-4 py-3 whitespace-nowrap">${rating}</td>
      <td class="px-4 py-3 max-w-[420px]">
        ${review.title ? `<div class="font-bold text-slate-200">${reviewQrEsc(review.title)}</div>` : ''}
        <div class="text-slate-400 whitespace-pre-wrap">${reviewQrEsc(review.message || '')}</div>
        ${review.photo_url ? `<a href="${reviewQrEsc(review.photo_url)}" target="_blank" rel="noopener" class="text-[10px] text-indigo-300 font-bold">View guest photo</a>` : ''}
      </td>
      <td class="px-4 py-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold border ${tone}">${reviewQrEsc(status.charAt(0).toUpperCase() + status.slice(1))}</span></td>
    </tr>`;
  }).join('');
}

async function loadReviewQr() {
  const statusEl = document.getElementById('reviewqr-status');
  const warning = document.getElementById('reviewqr-warning');
  const image = document.getElementById('reviewqr-image');
  const empty = document.getElementById('reviewqr-image-empty');
  const link = document.getElementById('reviewqr-url');
  const meta = document.getElementById('reviewqr-meta');
  if (!statusEl) return;
  try {
    const data = await api('/review-qr');
    reviewQrState.data = data;

    const connected = Boolean(data.connected);
    const reviewEnabled = data.review_enabled !== false;
    const url = data.review_url || '';
    statusEl.textContent = !reviewEnabled
      ? 'Disabled in Settings · guest reviews and review QR are off'
      : (connected
        ? (data.synced_at ? 'Connected · review QR generated and synced' : 'Connected · review QR generated, waiting for first sync')
        : (data.configured ? 'Booking website connection is disabled' : 'Booking website is not connected'));
    statusEl.className = 'text-sm font-bold ' + (!reviewEnabled ? 'text-rose-300' : (connected && url ? 'text-emerald-300' : 'text-amber-300'));

    if (warning) {
      if (!reviewEnabled) {
        warning.classList.remove('hidden');
        warning.textContent = 'Guest Review QR is disabled. Enable it in Settings → Room QR & Guest Services to show reviews in the Room QR guest portal and print the poster.';
      } else if (!data.configured) {
        warning.classList.remove('hidden');
        warning.textContent = 'Connect Nexuzy Booking in Settings → Integrations. The review QR is generated automatically after the connection is active.';
      } else if (!connected) {
        warning.classList.remove('hidden');
        warning.textContent = 'The booking website connection is disabled. Enable it in Settings → Integrations to sync the review QR.';
      } else if (!url) {
        warning.classList.remove('hidden');
        warning.textContent = 'The review QR is not ready yet. Press Sync to website, or check the integration connection.';
      } else {
        warning.classList.add('hidden');
      }
    }

    if (link) {
      if (url) {
        link.href = url;
        link.textContent = url;
        link.classList.remove('pointer-events-none');
      } else {
        link.href = '#';
        link.textContent = 'Not available';
        link.classList.add('pointer-events-none');
      }
    }

    if (meta) {
      const card = (label, value) => `<div class="p-2.5 bg-slate-800/50 border border-slate-700 rounded-lg"><div class="uppercase tracking-wider text-slate-500 text-[9px] font-bold">${label}</div><div class="text-slate-200 mt-0.5 break-words">${reviewQrEsc(String(value == null || value === '' ? '—' : value))}</div></div>`;
      meta.innerHTML = [
        card('Hotel name', data.hotel_name || '—'),
        card('Hotel email', data.hotel_email || '—'),
        card('Generated', data.generated_at ? String(data.generated_at).slice(0, 19) : 'Waiting'),
        card('Last synced to website', data.synced_at ? String(data.synced_at).slice(0, 19) : 'Not synced yet')
      ].join('');
    }

    if (empty) {
      empty.classList.toggle('hidden', Boolean(url) && reviewEnabled);
      if (!reviewEnabled) empty.textContent = 'Guest Review QR is disabled in Settings. Enable it to show the QR and poster.';
      else if (!url) empty.textContent = 'Connect the booking website to generate the review QR.';
    }
    if (image) {
      if (url && reviewEnabled) {
        try {
          const blob = await reviewQrAuthorizedBlob('/review-qr/poster?format=png');
          if (reviewQrState.imageUrl) URL.revokeObjectURL(reviewQrState.imageUrl);
          reviewQrState.imageUrl = URL.createObjectURL(blob);
          image.src = reviewQrState.imageUrl;
          image.classList.remove('hidden');
        } catch (err) {
          image.classList.add('hidden');
          if (empty) {
            empty.classList.remove('hidden');
            empty.textContent = err.message;
          }
        }
      } else {
        image.classList.add('hidden');
        image.removeAttribute('src');
      }
    }

    renderReviewQrReviews(data.reviews || []);
  } catch (err) {
    statusEl.textContent = 'Review QR could not be loaded';
    statusEl.className = 'text-sm font-bold text-rose-300';
    if (warning) {
      warning.classList.remove('hidden');
      warning.textContent = err.message;
    }
  }
}

async function openReviewQrPoster() {
  const popup = window.open('', '_blank');
  try {
    const blob = await reviewQrAuthorizedBlob('/review-qr/poster?format=pdf');
    const url = URL.createObjectURL(blob);
    if (popup) popup.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    if (popup) popup.close();
    alert(err.message);
  }
}

async function downloadReviewQrPng() {
  try {
    const blob = await reviewQrAuthorizedBlob('/review-qr/poster?format=png&download=1');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'guest-review-qr.png';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (err) {
    alert(err.message);
  }
}

async function copyReviewQrLink() {
  const url = reviewQrState.data && reviewQrState.data.review_url;
  if (!url) {
    alert('Connect the booking website first. The review link is generated automatically after the connection is active.');
    return;
  }
  try {
    if (navigator.clipboard) await navigator.clipboard.writeText(url);
    else {
      const input = document.createElement('input');
      input.value = url;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    }
    alert('Review link copied.');
  } catch (err) {
    alert(url);
  }
}

async function syncReviewQr() {
  try {
    const res = await api('/review-qr/sync', { method: 'POST', body: JSON.stringify({}) });
    alert(res.success ? 'Review QR generated and synced to the booking website.' : (res.error || 'Review QR could not be synced.'));
  } catch (err) {
    alert(err.message);
  }
  await loadReviewQr();
}

async function regenerateReviewQr() {
  if (!confirm('Create a new review QR? The old printed poster will stop opening the review form. Replace the printed poster after this change.')) return;
  try {
    const res = await api('/review-qr/regenerate', { method: 'POST', body: JSON.stringify({}) });
    if (res.success) alert('A new review QR was generated and synced to the website. Print the new poster.');
    else alert(res.error || 'The new review QR was generated here, but it could not be synced to the website. Press Sync to website.');
  } catch (err) {
    alert(err.message);
  }
  await loadReviewQr();
}
