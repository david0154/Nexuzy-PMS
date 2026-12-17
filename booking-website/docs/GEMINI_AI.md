# AI support chat and on-site PHP support bot

Nexuzy Booking includes an optional AI guest support chat and an AI helper that
writes coupon promotion details. Both use any **OpenAI-compatible** provider:

* Google Gemini (`https://generativelanguage.googleapis.com/v1beta/openai`)
* OpenAI (`https://api.openai.com/v1`)
* OpenRouter (`https://openrouter.ai/api/v1`)
* Groq (`https://api.groq.com/openai/v1`)
* Together AI (`https://api.together.xyz/v1`)
* Custom base URL (for example a local Ollama server at
  `http://localhost:11434/v1` or any other OpenAI-compatible server)

No API key is shipped with the website — the hotel adds its own key in the
admin panel.

## Small on-site PHP support bot

The support chat has its own on/off switch in **Admin → Settings → AI support**:
**Show the support chat on the website**. It is on by default. When it is off,
the chat button and panel are hidden and `POST /ai/chat` returns 403.

When the chat is on and external AI is off or fails, a small on-site PHP bot
(`app/Services/SupportBotService.php`) answers from the hotel's own
information. It does not need an API key or internet connection.

It answers about:

* Check-in and check-out times (Hotel information + Check-in instructions)
* Address and location
* Phone, WhatsApp and email
* Room types and starting prices (from Room types)
* Facilities and amenities (from Facilities)
* Booking steps, online payment and advance
* Cancellation and refund policy summaries
* Booking status and track links
* Feedback and contact form
* Any question that matches an active FAQ entry (Admin → FAQ)

When it cannot answer, it directs the guest to Call, WhatsApp, Email or the
Contact form.

## Enable external AI in the admin panel

1. Sign in as an administrator.
2. Open **Admin → Settings → AI support**.
3. Choose the **AI provider**. Gemini is the default.
4. For **Custom**, enter the base URL (and use the model name of that server).
5. Paste the **API key**.
6. Check the **Model** name for the chosen provider.
7. Set **Chat request limit per visitor per hour** (1–200, default 20).
8. Tick **Show the support chat on the website** to show the chat button.
9. Tick **Use external AI for the support chat** and save.
10. Click **Test AI connection**. A reply of `OK` confirms the key works.

The API key is encrypted with the application key before it is stored in the
`settings` table. It is never printed back into HTML or JavaScript. Leaving the
key field empty keeps the saved key. Use **Remove the saved API key** to delete
it.

## API request used by the website

The website sends this request server-side with cURL:

```bash
curl -X POST "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions" \
  -H "Authorization: Bearer $AI_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "gemini-2.5-flash",
    "messages": [
      {"role": "system", "content": "You are the website assistant..."},
      {"role": "user", "content": "What time is check-in?"}
    ]
  }'
```

* Endpoint: `{base URL}/chat/completions`
* Header: `Authorization: Bearer {key}`
* The server reads the reply from `choices[0].message.content`. Other common
  response shapes (`output_text`, `text`, `candidates[].content.parts[].text`)
  are accepted as a fallback.
* Each visitor IP can send the configured number of support chat questions per
  hour (`gemini_rate_limit`, default 20). This limit covers both external AI
  and the local bot.

## Where AI is used

* **Guest support chat** (bottom-right on public pages): guests ask general
  questions about rooms, facilities and the stay. The AI is told not to invent
  availability, prices, booking status or payment details. It directs guests to
  the hotel for booking confirmation, changes, refunds or complaints.
* **Coupon promotion writer** (Admin → Coupons): type a short topic, click
  **Write details with AI**, then review and edit the text before saving. The
  coupon must still be saved by a manager or administrator.

## Human support and feedback

* Call, WhatsApp, Email and Feedback links always stay visible in the support
  panel.
* Public **Contact** page form creates a guest message in Admin → Guest messages.
* Public **Feedback** form (`/contact#feedback`) stores suggestions, appreciation
  and complaints in the same inbox with subject `Guest feedback`.
* Public **Reviews** page (`/reviews`) accepts guest reviews. Reviews stay hidden
  until a staff member approves them in **Admin → Guest reviews**.

## Privacy and safety

* Do not paste card details, passwords or personal identity documents into the
  AI chat. The chat note tells guests to contact the hotel for booking
  confirmation.
* Replies are rendered as plain text, never as HTML.
* The API key is stored encrypted. Provider errors are logged without the key.
