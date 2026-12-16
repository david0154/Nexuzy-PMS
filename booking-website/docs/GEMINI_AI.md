# Gemini AI support and offer writer

Nexuzy Booking 1.2.7 adds an optional AI guest support widget and an AI helper
that writes coupon promotion details. Both use the Google Gemini Interactions
API. No API key is shipped with the website — the hotel adds its own key in the
admin panel.

## Enable in the admin panel

1. Sign in as an administrator.
2. Open **Admin → Settings → Gemini AI**.
3. Paste the **Gemini API key**.
4. Keep the model as `gemini-4-carbon` or enter another supported model name.
5. Set **AI request limit per visitor per hour** (1–200, default 20).
6. Tick **Enable AI support on the website** and save.
7. Click **Test Gemini connection**. A reply of `OK` confirms the key works.

The API key is encrypted with the application key before it is stored in the
`settings` table. It is never printed back into HTML or JavaScript. Leaving the
key field empty keeps the saved key. Use **Remove the saved API key** to delete
it.

## API request used by the website

The website sends this request server-side with cURL:

```bash
curl -X POST "https://generativelanguage.googleapis.com/v1beta/interactions" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "gemini-4-carbon",
    "input": "Explain how AI works in a few words"
  }'
```

* Endpoint: `https://generativelanguage.googleapis.com/v1beta/interactions`
* Header: `x-goog-api-key`
* JSON body: `model` and `input`
* The website limits each visitor IP to the configured number of AI questions
  per hour (`gemini_rate_limit`, default 20).
* The server reads the reply from `output_text`, `output`, or
  `candidates[].content.parts[].text` so newer API response shapes still work.

## Where AI is used

* **Guest support widget** (bottom-right on public pages): guests ask general
  questions about rooms, facilities and the stay. The assistant is told not to
  invent availability, prices, booking status or payment details. It directs
  guests to the hotel for booking confirmation, changes, refunds or complaints.
  Even when AI is off, the widget still shows Call, WhatsApp, Email and Feedback
  links to the hotel team.
* **Coupon promotion writer** (Admin → Coupons): type a short topic, click
  **Write details with AI**, then review and edit the text before saving. The
  coupon must still be saved by a manager or administrator.

## Human support and feedback

* Public **Contact** page form creates a guest message in Admin → Guest messages.
* Public **Feedback** form (`/contact#feedback`) stores suggestions, appreciation
  and complaints in the same inbox with subject `Guest feedback`.
* Public **Reviews** page (`/reviews`) accepts guest reviews. Reviews stay hidden
  until a staff member approves them in **Admin → Guest reviews**.
* Every booking page shows hotel phone, email and WhatsApp. After a reservation
  request without online payment, the page clearly says the room is **not
  confirmed** and provides a WhatsApp button with the booking number, guest name,
  dates and room already written into the message.

## Privacy and safety

* Do not paste card details, passwords or personal identity documents into the
  AI chat. The widget note tells guests to contact the hotel for booking
  confirmation.
* AI replies are rendered as plain text, never as HTML.
* The API key is stored encrypted. Errors from Gemini are logged without the key.
* Leaving AI disabled keeps the website fully functional with human contact
  options only.
