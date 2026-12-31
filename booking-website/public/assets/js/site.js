/* Nexuzy Booking — public site scripts (vanilla JS, no dependencies) */
(function () {
    'use strict';

    var doc = document;
    var root = doc.documentElement;

    /* ---------------- theme ---------------- */
    var stored = null;
    try { stored = localStorage.getItem('nxb-theme'); } catch (e) { stored = null; }
    if (stored === 'dark' || stored === 'light') {
        root.setAttribute('data-theme', stored);
    }
    doc.addEventListener('click', function (event) {
        var toggle = event.target.closest('[data-theme-toggle]');
        if (!toggle) { return; }
        var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        try { localStorage.setItem('nxb-theme', next); } catch (e) {}
    });

    /* Appearance theme: the hotel's saved theme is used for every visitor and
       only an administrator can change it in Admin → Settings → Branding. */

    /* ---------------- mobile navigation ---------------- */
    var navToggle = doc.querySelector('[data-nav-toggle]');
    var nav = doc.querySelector('[data-nav]');
    if (navToggle && nav) {
        navToggle.addEventListener('click', function () {
            var open = nav.classList.toggle('is-open');
            navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
    }

    /* ---------------- header shadow ---------------- */
    var header = doc.querySelector('[data-header]');
    if (header) {
        var onScroll = function () {
            header.classList.toggle('is-scrolled', window.scrollY > 8);
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        onScroll();
    }

    /* ---------------- flash dismiss ---------------- */
    doc.addEventListener('click', function (event) {
        var button = event.target.closest('[data-dismiss-flash]');
        if (button) {
            var flash = button.closest('[data-flash]');
            if (flash) { flash.remove(); }
        }
    });

    /* ---------------- date fields ---------------- */
    doc.querySelectorAll('[data-search-form]').forEach(function (form) {
        var checkin = form.querySelector('[data-checkin]');
        var checkout = form.querySelector('[data-checkout]');
        if (!checkin || !checkout) { return; }
        var addDays = function (iso, days) {
            var parts = String(iso || '').split('-');
            if (parts.length !== 3) { return ''; }
            var date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
            if (isNaN(date.getTime())) { return ''; }
            date.setUTCDate(date.getUTCDate() + Number(days || 0));
            return date.toISOString().slice(0, 10);
        };
        var sync = function () {
            if (!checkin.value) { return; }
            var nextDay = addDays(checkin.value, 1);
            if (!nextDay) { return; }
            checkout.min = nextDay;
            if (!checkout.value || checkout.value <= checkin.value) {
                checkout.value = nextDay;
            }
        };
        checkin.addEventListener('change', sync);
        checkin.addEventListener('input', sync);
        checkout.addEventListener('change', function () {
            if (checkin.value && checkout.value && checkout.value <= checkin.value) {
                checkout.value = addDays(checkin.value, 1);
            }
        });
        form.addEventListener('submit', function () {
            if (checkin.value && (!checkout.value || checkout.value <= checkin.value)) {
                checkout.value = addDays(checkin.value, 1);
            }
        });
        sync();
    });

    /* ---------------- gallery lightbox ---------------- */
    var lightbox = null;
    var buildLightbox = function () {
        var box = doc.createElement('div');
        box.className = 'lightbox';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.hidden = true;
        box.innerHTML = '<button type="button" class="lightbox__close" aria-label="Close image">&times;</button>' +
            '<div><img alt=""><p class="lightbox__caption"></p></div>';
        doc.body.appendChild(box);
        box.addEventListener('click', function (event) {
            if (event.target === box || event.target.closest('.lightbox__close')) {
                box.hidden = true;
            }
        });
        doc.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') { box.hidden = true; }
        });
        return box;
    };
    doc.addEventListener('click', function (event) {
        var link = event.target.closest('[data-lightbox]');
        if (!link) { return; }
        event.preventDefault();
        lightbox = lightbox || buildLightbox();
        var img = lightbox.querySelector('img');
        img.src = link.getAttribute('href');
        img.alt = link.querySelector('img') ? link.querySelector('img').alt : '';
        lightbox.querySelector('.lightbox__caption').textContent = link.getAttribute('data-caption') || '';
        lightbox.hidden = false;
    });

    /* ---------------- checkout: booking method ---------------- */
    var methodInputs = doc.querySelectorAll('[data-method]');
    if (methodInputs.length) {
        var refresh = function () {
            var selected = doc.querySelector('[data-method]:checked');
            doc.querySelectorAll('[data-method-note]').forEach(function (note) {
                note.hidden = note.getAttribute('data-method-note') !== (selected ? selected.value : '');
            });
            var submit = doc.querySelector('[data-book-submit]');
            if (submit && selected) {
                submit.textContent = submit.getAttribute('data-label-' + selected.value) || submit.textContent;
            }
        };
        methodInputs.forEach(function (input) { input.addEventListener('change', refresh); });
        refresh();
    }

    /* ---------------- checkout: guest count + double submit guard ---------------- */
    var guestCountForm = doc.querySelector('[data-guest-count-form]');
    if (guestCountForm) {
        guestCountForm.querySelectorAll('[data-guest-count]').forEach(function (select) {
            select.addEventListener('change', function () {
                // Reload the checkout with the new guest count so the server
                // recalculates rooms, capacity and the total.
                guestCountForm.submit();
            });
        });
    }
    var checkoutForm = doc.querySelector('[data-checkout-form]');
    if (checkoutForm) {
        checkoutForm.addEventListener('submit', function () {
            var submit = checkoutForm.querySelector('[data-book-submit]');
            if (!submit) { return; }
            window.setTimeout(function () {
                submit.disabled = true;
                submit.classList.add('is-loading');
                submit.textContent = 'Please wait…';
            }, 20);
        });
    }

    /* ---------------- online payments: Razorpay / Cashfree / Paytm ---------------- */
    function loadScriptOnce(src, check) {
        if (check()) { return Promise.resolve(true); }
        return new Promise(function (resolve) {
            var script = doc.createElement('script');
            script.src = src;
            script.async = true;
            script.onload = function () { resolve(true); };
            script.onerror = function () { resolve(false); };
            doc.head.appendChild(script);
        });
    }
    function loadRazorpay() {
        return loadScriptOnce('https://checkout.razorpay.com/v1/checkout.js', function () { return !!window.Razorpay; });
    }
    function loadCashfree() {
        return loadScriptOnce('https://sdk.cashfree.com/js/v3/cashfree.js', function () { return !!window.Cashfree; });
    }
    function loadPaytm(host, mid) {
        return loadScriptOnce(host + '/merchantpgpui/checkoutjs/merchants/' + encodeURIComponent(mid) + '.js', function () {
            return !!(window.Paytm && window.Paytm.CheckoutJS);
        });
    }

    function postJSON(url, payload, token) {
        return fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
                'X-CSRF-Token': token
            },
            credentials: 'same-origin',
            body: JSON.stringify(payload)
        }).then(function (response) {
            return response.text().then(function (text) {
                var parsed = null;
                try { parsed = JSON.parse(text); } catch (err) { parsed = null; }
                if (parsed && typeof parsed === 'object') { return parsed; }
                return {
                    success: false,
                    error: response.ok
                        ? 'Unexpected server response. Please reload the page and try again.'
                        : 'The payment server returned an error (' + response.status + '). Please try again or contact the hotel.'
                };
            });
        });
    }

    var payButton = doc.querySelector('[data-pay]');
    if (payButton) {
        var status = doc.querySelector('[data-pay-status]');
        var setStatus = function (message, isError) {
            if (!status) { return; }
            status.textContent = message;
            status.className = 'alert ' + (isError ? 'alert--danger' : 'alert--info');
            status.hidden = false;
        };
        var gatewayConfig = {};
        try { gatewayConfig = JSON.parse(payButton.getAttribute('data-gateway-config') || '{}'); } catch (err) { gatewayConfig = {}; }
        var gatewayRadios = doc.querySelectorAll('input[name="gateway-choice"]');
        var selectedGateway = function () {
            var checked = doc.querySelector('input[name="gateway-choice"]:checked');
            return checked ? checked.value : (payButton.getAttribute('data-gateway') || 'razorpay');
        };
        var gatewayNote = doc.querySelector('[data-gateway-note]');
        var refreshGatewayNote = function () {
            if (!gatewayNote) { return; }
            var gw = selectedGateway();
            var cfg = gatewayConfig[gw] || {};
            var label = gw.charAt(0).toUpperCase() + gw.slice(1);
            if (cfg.test_mode) {
                gatewayNote.textContent = label + ' is in TEST mode: use ' + label + ' test payment details, no real money is taken.';
                gatewayNote.hidden = false;
            } else {
                gatewayNote.hidden = true;
            }
            payButton.textContent = 'Pay ' + (payButton.getAttribute('data-amount-label') || 'securely') + ' with ' + label;
        };
        gatewayRadios.forEach(function (radio) {
            radio.addEventListener('change', refreshGatewayNote);
        });
        refreshGatewayNote();

        payButton.addEventListener('click', function () {
            var csrf = payButton.getAttribute('data-csrf') || '';
            // The signed guest link is sent along so a payment opened from an
            // emailed booking link is authorised even before the guest signs in.
            var accessToken = payButton.getAttribute('data-token') || '';
            var gateway = selectedGateway();
            var orderUrl = payButton.getAttribute('data-order-url');
            var verifyUrl = payButton.getAttribute('data-verify-url');
            var verifyRazorpay = function (checkout, response) {
                setStatus('Verifying your payment with the bank…', false);
                postJSON(verifyUrl, {
                    t: accessToken,
                    gateway: 'razorpay',
                    razorpay_order_id: response.razorpay_order_id,
                    razorpay_payment_id: response.razorpay_payment_id,
                    razorpay_signature: response.razorpay_signature
                }, csrf).then(function (verified) {
                    if (verified.success) {
                        window.location.href = verified.redirect;
                        return;
                    }
                    payButton.disabled = false;
                    setStatus(verified.error || 'The payment could not be verified. Please contact the hotel.', true);
                }).catch(function () {
                    payButton.disabled = false;
                    setStatus('The payment result could not be confirmed. If money was debited, the hotel will reconcile it.', true);
                });
            };
            payButton.disabled = true;
            setStatus('Starting a secure payment…', false);

            postJSON(orderUrl, { t: accessToken, gateway: gateway }, csrf)
                .then(function (data) {
                    if (!data.success) { throw new Error(data.error || 'The payment could not be started.'); }
                    var checkout = data.checkout || {};
                    var gw = checkout.gateway || gateway;

                    if (gw === 'cashfree') {
                        return loadCashfree().then(function (loaded) {
                            if (!loaded) { throw new Error('The Cashfree payment window could not be loaded. Check your connection.'); }
                            setStatus('Opening Cashfree secure checkout…', false);
                            var cashfree = window.Cashfree({ mode: checkout.mode === 'production' ? 'production' : 'sandbox' });
                            return cashfree.checkout({
                                paymentSessionId: checkout.payment_session_id,
                                redirectTarget: '_self'
                            }).then(function (result) {
                                if (result && result.error) {
                                    throw new Error(result.error.message || 'Cashfree checkout could not be opened.');
                                }
                                // With redirectTarget '_self' the browser returns to the
                                // server return URL, which verifies the payment.
                                setStatus('Waiting for Cashfree to confirm the payment…', false);
                            });
                        });
                    }

                    if (gw === 'paytm') {
                        var host = checkout.host || 'https://securegw-stage.paytm.in';
                        var mid = checkout.mid || '';
                        return loadPaytm(host, mid).then(function (loaded) {
                            if (!loaded) { throw new Error('The Paytm payment window could not be loaded. Check your connection.'); }
                            setStatus('Opening Paytm secure checkout…', false);
                            var config = {
                                root: '',
                                flow: 'DEFAULT',
                                data: {
                                    orderId: checkout.order_id,
                                    token: checkout.txn_token,
                                    tokenType: 'TXN_TOKEN',
                                    amount: checkout.amount
                                },
                                merchant: { redirect: true },
                                handler: {
                                    notifyMerchant: function (eventName) {
                                        if (eventName === 'APP_CLOSED') {
                                            payButton.disabled = false;
                                            setStatus('Payment was cancelled. You can try again whenever you are ready.', true);
                                        }
                                    }
                                }
                            };
                            return window.Paytm.CheckoutJS.init(config).then(function () {
                                return window.Paytm.CheckoutJS.invoke();
                            });
                        });
                    }

                    return loadRazorpay().then(function (loaded) {
                        if (!loaded) { throw new Error('The payment window could not be loaded. Check your connection.'); }
                        var rzp = new window.Razorpay({
                            key: checkout.key_id,
                            amount: checkout.amount,
                            currency: checkout.currency,
                            order_id: checkout.order_id,
                            name: checkout.name,
                            description: checkout.description,
                            prefill: checkout.prefill || {},
                            notes: checkout.notes || {},
                            theme: { color: '#0f3d3e' },
                            handler: function (response) { verifyRazorpay(checkout, response); },
                            modal: {
                                ondismiss: function () {
                                    payButton.disabled = false;
                                    setStatus('Payment was cancelled. You can try again whenever you are ready.', true);
                                }
                            }
                        });
                        rzp.on('payment.failed', function (response) {
                            payButton.disabled = false;
                            var reason = response && response.error && response.error.description
                                ? response.error.description
                                : 'The payment failed. Please try another method.';
                            var code = response && response.error && response.error.reason ? ' (' + response.error.reason + ')' : '';
                            setStatus(reason + code + ' You can try again — a new order is created for each attempt.', true);
                        });
                        rzp.open();
                    });
                })
                .catch(function (error) {
                    payButton.disabled = false;
                    setStatus(error.message || 'The payment could not be started.', true);
                });
        });
    }

    /* ---------------- booking status polling ---------------- */
    var poller = doc.querySelector('[data-poll-status]');
    if (poller) {
        var url = poller.getAttribute('data-poll-status');
        var badge = doc.querySelector('[data-status-badge]');
        var timer = window.setInterval(function () {
            fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
                .then(function (r) { return r.json(); })
                .then(function (data) {
                    if (!data.success) { return; }
                    if (badge && data.status && badge.getAttribute('data-status') !== data.status) {
                        window.location.reload();
                    }
                })
                .catch(function () {});
        }, 20000);
        window.addEventListener('beforeunload', function () { window.clearInterval(timer); });
    }

    /* ---------------- support / AI chat widget ---------------- */
    var supportWidget = doc.querySelector('[data-support-widget]');
    if (supportWidget) {
        var supportToggle = supportWidget.querySelector('[data-support-toggle]');
        var supportPanel = supportWidget.querySelector('[data-support-panel]');
        var supportClose = supportWidget.querySelector('[data-support-close]');
        var supportMessages = supportWidget.querySelector('[data-support-messages]');
        var aiForm = supportWidget.querySelector('[data-ai-form]');
        var csrfMeta = doc.querySelector('meta[name="csrf-token"]');
        var csrfToken = csrfMeta ? csrfMeta.getAttribute('content') : '';

        var setSupportOpen = function (open) {
            if (!supportPanel || !supportToggle) { return; }
            supportPanel.hidden = !open;
            supportToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (open) {
                var input = supportPanel.querySelector('input[name="message"]');
                if (input) { input.focus(); }
            }
        };
        if (supportToggle) {
            supportToggle.addEventListener('click', function () {
                setSupportOpen(supportPanel ? supportPanel.hidden : false);
            });
        }
        if (supportClose) {
            supportClose.addEventListener('click', function () { setSupportOpen(false); });
        }
        var addSupportMessage = function (text, who) {
            if (!supportMessages) { return null; }
            var bubble = doc.createElement('div');
            bubble.className = 'support-msg support-msg--' + who;
            bubble.textContent = text;
            supportMessages.appendChild(bubble);
            supportMessages.scrollTop = supportMessages.scrollHeight;
            return bubble;
        };
        supportWidget.querySelectorAll('[data-support-chip]').forEach(function (chip) {
            chip.addEventListener('click', function () {
                if (!aiForm) { return; }
                var input = aiForm.querySelector('input[name="message"]');
                if (input) { input.value = chip.getAttribute('data-support-chip') || chip.textContent.trim(); }
                if (typeof aiForm.requestSubmit === 'function') {
                    aiForm.requestSubmit();
                } else {
                    aiForm.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
                }
            });
        });
        if (aiForm) {
            aiForm.addEventListener('submit', function (event) {
                event.preventDefault();
                var input = aiForm.querySelector('input[name="message"]');
                var button = aiForm.querySelector('button[type="submit"]');
                var message = input ? input.value.trim() : '';
                if (!message) { return; }
                addSupportMessage(message, 'user');
                if (input) { input.value = ''; }
                if (button) { button.disabled = true; }
                var thinking = addSupportMessage('Thinking…', 'bot support-msg--thinking');
                fetch(aiForm.getAttribute('data-ai-endpoint'), {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        'Content-Type': 'application/json',
                        'Accept': 'application/json',
                        'X-CSRF-Token': csrfToken
                    },
                    body: JSON.stringify({ message: message })
                })
                    .then(function (r) { return r.json(); })
                    .then(function (data) {
                        if (thinking) { thinking.remove(); }
                        if (data && data.success && data.reply) {
                            addSupportMessage(data.reply, 'bot');
                        } else {
                            addSupportMessage((data && data.error) ? data.error : 'The assistant could not answer. Please contact the hotel team.', 'bot');
                        }
                    })
                    .catch(function () {
                        if (thinking) { thinking.remove(); }
                        addSupportMessage('The assistant is unavailable right now. Please contact the hotel team.', 'bot');
                    })
                    .finally(function () {
                        if (button) { button.disabled = false; }
                        if (input) { input.focus(); }
                    });
            });
        }
    }
}());
