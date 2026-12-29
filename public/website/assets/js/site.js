/* Nexuzy PMS — homepage interactions */
(() => {
  'use strict';

  const screens = [
    { file: 'dashboard.png', title: 'Operations dashboard', category: 'operations', label: 'Dashboard', alt: 'Nexuzy PMS dashboard with live occupancy, room rack, collections, arrivals and the weather panel.' },
    { file: 'front-desk.png', title: 'Front desk & in-house stays', category: 'front-desk', label: 'Front desk', alt: 'Front desk view with occupied stays, expected arrivals and check-in actions.' },
    { file: 'group-bookings.png', title: 'Group bookings with staggered stays', category: 'front-desk', label: 'Groups', alt: 'Group master booking with four room slots, cooling type, advance share and independent check-in.' },
    { file: 'group-checkout.png', title: 'Group checkout bill type', category: 'front-desk', label: 'Group checkout', alt: 'Group checkout window with With GST selected by default and a Without GST option.' },
    { file: 'reservation-app.png', title: 'Reservations workspace', category: 'front-desk', label: 'Reservations', alt: 'Reservations workspace for searching and managing hotel bookings.' },
    { file: 'reservation-booking.png', title: 'Create a reservation', category: 'front-desk', label: 'Booking form', alt: 'New reservation form with guest, stay dates, room, cooling type and payment details.' },
    { file: 'rooms-and-rates.png', title: 'Rooms, types and rates', category: 'operations', label: 'Rooms & HK', alt: 'Room rack with housekeeping status, room types and nightly rates.' },
    { file: 'room-allocation.png', title: 'Smart room allocation', category: 'front-desk', label: 'Allocation', alt: 'Room allocation screen with ranked room suggestions and availability for the stay dates.' },
    { file: 'room-qr.png', title: 'Guest room QR portal', category: 'front-desk', label: 'Room QR', alt: 'Room QR panel with a printable A4 poster and the private guest portal link for each room.' },
    { file: 'review-qr.png', title: 'Review QR and guest reviews', category: 'front-desk', label: 'Review QR', alt: 'Review QR panel with guest reviews, graphical star ratings and review tools.' },
    { file: 'cashier-shifts.png', title: 'Cashier shifts and day end', category: 'front-desk', label: 'Cashier', alt: 'Open cashier shift with cash, UPI and card collections and shift reconciliation history.' },
    { file: 'night-audit.png', title: 'Night audit and business date', category: 'front-desk', label: 'Night audit', alt: 'Night audit screen with tonight rent posting plan and past audit runs.' },
    { file: 'revenue-demand.png', title: 'Revenue management: demand and pricing', category: 'revenue', label: 'Revenue', alt: 'Revenue management dashboard with demand, free rooms and the current selling price per date.' },
    { file: 'revenue-calendar.png', title: 'Revenue calendar', category: 'revenue', label: 'Calendar', alt: 'Monthly revenue calendar with occupancy, free rooms, average rate and demand bands.' },
    { file: 'revenue-offers.png', title: 'Low-demand offers', category: 'revenue', label: 'Offers', alt: 'Low-demand promotional rate offers with reason, approve, edit and reject actions.' },
    { file: 'revenue-settings.png', title: 'Pricing policy and price guard', category: 'revenue', label: 'Policy', alt: 'Revenue pricing policy with thresholds, increase limits, price guard and low-demand switch.' },
    { file: 'restaurant-menu.png', title: 'Menu management and stock link', category: 'restaurant', label: 'Restaurant', alt: 'Restaurant menu manager with dishes, prices, category, tax and store stock link per portion.' },
    { file: 'restaurant-tables.png', title: 'Table bookings & advances', category: 'restaurant', label: 'Table booking', alt: 'Restaurant table bookings with guest, time, table, guests and advance payment.' },
    { file: 'restaurant-pos.png', title: 'Restaurant POS', category: 'restaurant', label: 'POS', alt: 'Restaurant POS order screen with menu, cart and payment options.' },
    { file: 'restaurant-kds.png', title: 'Kitchen display system', category: 'restaurant', label: 'KDS', alt: 'Kitchen display with live order tickets by station and ready status.' },
    { file: 'billing-gst-folio.png', title: 'Guest folios & payments', category: 'billing', label: 'Billing', alt: 'Guest folio with itemised room charges, payments, invoice number and balance.' },
    { file: 'without-gst-checkout.png', title: 'Checkout with With GST and Without GST bill type', category: 'billing', label: 'Checkout', alt: 'Room checkout preview with With GST selected by default and a Without GST option.' },
    { file: 'gst-invoice.png', title: 'India GST tax invoice', category: 'billing', label: 'GST invoice', alt: 'Printable India GST tax invoice with HSN, tax breakup, bank details, UPI and amount in words.' },
    { file: 'accounting-dashboard.png', title: 'Accounting dashboard', category: 'billing', label: 'Accounting', alt: 'Double-entry accounting dashboard with receipts, payments and cash position.' },
    { file: 'accounting-accounts.png', title: 'Chart of accounts', category: 'billing', label: 'Accounts', alt: 'Chart of accounts with account groups, codes and account types.' },
    { file: 'accounting-vouchers.png', title: 'Vouchers: JV, PV, RV and CV', category: 'billing', label: 'Vouchers', alt: 'Voucher list with journal, payment, receipt and contra vouchers and posted amounts.' },
    { file: 'accounting-trial-balance.png', title: 'Trial balance', category: 'billing', label: 'Trial balance', alt: 'Trial balance with opening, period and closing debit and credit balances.' },
    { file: 'accounting-gst.png', title: 'GST working papers', category: 'billing', label: 'GST papers', alt: 'GST report with output and input tax by rate and GSTR-1 and GSTR-3B working papers.' },
    { file: 'accounting-receivables.png', title: 'Receivables and ageing', category: 'billing', label: 'Receivables', alt: 'Guest receivables list with invoice, balance and ageing bucket.' },
    { file: 'accounting-bank.png', title: 'Bank reconciliation', category: 'billing', label: 'Bank recon', alt: 'Bank reconciliation with imported statement lines matched to posted vouchers.' },
    { file: 'inventory.png', title: 'Store items and purchasing', category: 'operations', label: 'Inventory', alt: 'Stock items with store code, unit, cost and low-stock flag, plus suppliers and purchase orders.' },
    { file: 'expenses.png', title: 'Hotel expense ledger', category: 'operations', label: 'Expenses', alt: 'Hotel expense ledger for recording operating costs and payment methods.' },
    { file: 'reports.png', title: 'Occupancy, ADR and RevPAR', category: 'operations', label: 'Reports', alt: 'Performance report with occupancy, ADR, RevPAR and revenue by room type.' },
    { file: 'settings.png', title: 'Settings, backups & integrations', category: 'operations', label: 'Settings', alt: 'Settings screen with portable backup, Google Drive, SMTP and system configuration.' },
    { file: 'settings-tax-review.png', title: 'Without GST switch and guest portal settings', category: 'operations', label: 'Tax & reviews', alt: 'Settings screen with the Without GST checkout switch, Room QR options and Review QR option.' },
    { file: 'setup-step-1.png', title: 'First-run setup: hotel and bank', category: 'setup', label: 'Setup · 01', alt: 'First-run setup wizard for hotel name, address, logo and GSTIN.' },
    { file: 'setup-step-2.png', title: 'First-run setup: banking, tax and admin', category: 'setup', label: 'Setup · 02', alt: 'First-run setup wizard for bank, UPI, tax rates and the master administrator account.' }
  ];

  const gallery = document.querySelector('[data-gallery]');
  const countNode = document.querySelector('[data-gallery-count]');
  const filters = [...document.querySelectorAll('[data-filter]')];
  const mobileToggle = document.querySelector('[data-mobile-toggle]');
  const mobileMenu = document.querySelector('[data-mobile-menu]');
  const header = document.querySelector('.site-header');
  let activeFilter = 'all';
  let lightboxItems = [];
  let lightboxIndex = 0;

  const lightbox = document.getElementById('lightbox');
  const lightboxImage = document.querySelector('[data-lightbox-image]');
  const lightboxTitle = document.querySelector('[data-lightbox-title]');
  const lightboxCounter = document.querySelector('[data-lightbox-counter]');
  const lightboxPrev = document.querySelector('[data-lightbox-prev]');
  const lightboxNext = document.querySelector('[data-lightbox-next]');
  let lastLightboxTrigger = null;

  function renderScreens() {
    if (!gallery) return;
    gallery.innerHTML = screens.map((screen, index) => `
      <article class="shot-card reveal" data-category="${screen.category}" data-title="${screen.title}">
        <button class="shot-button" type="button" data-shot-index="${index}" aria-label="Open ${screen.title} screenshot">
          <span class="shot-media">
            <img src="assets/screenshots/${screen.file}" alt="${screen.alt}" loading="lazy" decoding="async">
          </span>
        </button>
        <div class="shot-meta">
          <div class="shot-title">
            <strong>${screen.title}</strong>
            <span>${screen.label}</span>
          </div>
          <span class="shot-arrow" aria-hidden="true">
            <svg class="icon"><use href="#icon-arrow-up-right"></use></svg>
          </span>
        </div>
      </article>
    `).join('');
  }

  function updateGallery() {
    if (!gallery) return;
    const cards = [...gallery.querySelectorAll('.shot-card')];
    let visible = 0;
    cards.forEach((card) => {
      const match = activeFilter === 'all' || card.dataset.category === activeFilter;
      card.hidden = !match;
      if (match) visible += 1;
    });
    if (countNode) countNode.innerHTML = `<strong>${visible}</strong> of ${screens.length} screens`;
    filters.forEach((button) => {
      const isActive = button.dataset.filter === activeFilter;
      button.classList.toggle('is-active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    });
  }

  function setFilter(filter) {
    activeFilter = filter;
    updateGallery();
  }

  function renderLightbox() {
    if (!lightbox || !lightboxImage) return;
    const item = lightboxItems[lightboxIndex];
    if (!item) return;
    lightboxImage.src = item.src;
    lightboxImage.alt = item.alt || item.title;
    lightboxTitle.textContent = item.title;
    lightboxCounter.textContent = `${lightboxIndex + 1} / ${lightboxItems.length}`;
    if (lightboxPrev) lightboxPrev.disabled = lightboxItems.length < 2;
    if (lightboxNext) lightboxNext.disabled = lightboxItems.length < 2;
  }

  function openLightbox(items, index, trigger) {
    if (!lightbox || !items.length) return;
    lightboxItems = items;
    lightboxIndex = index;
    lastLightboxTrigger = trigger || null;
    renderLightbox();
    lightbox.classList.add('is-open');
    lightbox.setAttribute('aria-hidden', 'false');
    document.body.classList.add('lightbox-open');
    lightbox.querySelector('[data-lightbox-close]')?.focus();
  }

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.classList.remove('is-open');
    lightbox.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('lightbox-open');
    if (lastLightboxTrigger) lastLightboxTrigger.focus();
    lastLightboxTrigger = null;
  }

  function stepLightbox(direction) {
    if (lightboxItems.length < 2) return;
    lightboxIndex = (lightboxIndex + direction + lightboxItems.length) % lightboxItems.length;
    renderLightbox();
  }

  function openFromGallery(index, trigger) {
    const visibleButtons = [...gallery.querySelectorAll('.shot-button')]
      .filter((button) => !button.closest('.shot-card').hidden);
    const items = visibleButtons.map((button) => {
      const screen = screens[Number(button.dataset.shotIndex)];
      return {
        src: `assets/screenshots/${screen.file}`,
        title: screen.title,
        alt: screen.alt
      };
    });
    const visibleIndex = visibleButtons.indexOf(trigger);
    openLightbox(items, visibleIndex >= 0 ? visibleIndex : index, trigger);
  }

  function setupReveals() {
    const revealItems = [...document.querySelectorAll('.reveal')];
    if (!revealItems.length) return;
    if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      revealItems.forEach((item) => item.classList.add('is-visible'));
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -30px 0px' });
    revealItems.forEach((item) => observer.observe(item));
  }

  function setupMobileMenu() {
    if (!mobileToggle || !mobileMenu) return;
    const close = () => {
      mobileMenu.classList.remove('is-open');
      mobileToggle.setAttribute('aria-expanded', 'false');
    };
    mobileToggle.addEventListener('click', () => {
      const open = !mobileMenu.classList.contains('is-open');
      mobileMenu.classList.toggle('is-open', open);
      mobileToggle.setAttribute('aria-expanded', String(open));
    });
    mobileMenu.querySelectorAll('a').forEach((link) => link.addEventListener('click', close));
    window.addEventListener('resize', () => {
      if (window.innerWidth > 1060) close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close();
    });
  }

  function setupHeader() {
    if (!header) return;
    const update = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
    update();
    window.addEventListener('scroll', update, { passive: true });
  }

  renderScreens();
  updateGallery();
  setupReveals();
  setupMobileMenu();
  setupHeader();

  filters.forEach((button) => {
    button.addEventListener('click', () => setFilter(button.dataset.filter));
  });

  gallery?.addEventListener('click', (event) => {
    const button = event.target.closest('.shot-button');
    if (!button) return;
    openFromGallery(Number(button.dataset.shotIndex), button);
  });

  const bookingShots = [...document.querySelectorAll('[data-booking-shot]')];
  bookingShots.forEach((button, index) => {
    button.addEventListener('click', () => {
      const items = bookingShots.map((item) => ({
        src: item.dataset.src,
        title: item.dataset.title || 'Booking website screenshot',
        alt: item.querySelector('img')?.alt || item.dataset.title || 'Booking website screenshot'
      }));
      openLightbox(items, index, button);
    });
  });

  lightbox?.addEventListener('click', (event) => {
    if (event.target.closest('[data-lightbox-close]') || event.target.closest('[data-lightbox-backdrop]')) {
      closeLightbox();
      return;
    }
    if (event.target.closest('[data-lightbox-prev]')) stepLightbox(-1);
    if (event.target.closest('[data-lightbox-next]')) stepLightbox(1);
  });

  document.addEventListener('keydown', (event) => {
    if (!lightbox?.classList.contains('is-open')) return;
    if (event.key === 'Escape') closeLightbox();
    if (event.key === 'ArrowLeft') stepLightbox(-1);
    if (event.key === 'ArrowRight') stepLightbox(1);
  });

  document.querySelectorAll('[data-year]').forEach((node) => {
    node.textContent = String(new Date().getFullYear());
  });
})();
