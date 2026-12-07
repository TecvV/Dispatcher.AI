# NitiVox.AI

NitiVox.AI is a voice-first autonomous communication platform built around real-time AI calling, call intelligence, reusable voice memory, and multi-contact voice workflows.

## Product Overview

The current product surface is built around voice automation rather than the older dispatch-and-listener marketplace model.

### Core capabilities
- **Research Calls**
  - launch AI-led outbound calls to multiple contacts
  - ask a common objective-driven prompt
  - collect call outcomes and synthesize a recommendation
- **AI Body Double**
  - start an AI-led phone call on the user's behalf
  - let the AI answer naturally during the call
  - use configurable roles such as supportive companion, coach, professional assistant, or partner-style voice
- **Smart Gap Handling**
  - if the AI lacks a fact, it does not guess
  - it creates a smart-gap ticket for missing information
  - the user can later resolve the answer and optionally trigger a callback
- **Ghost Mode / Agent Lab**
  - configure silent-monitor style assistance settings
  - prepare supervised voice workflows and future call co-piloting
- **Background Intelligence**
  - store reusable memory notes
  - query prior call summaries and saved facts
  - retrieve prior context to support current calls
- **Call Intelligence**
  - save the message sent by the AI
  - extract important ideas spoken by the contact
  - store summaries and key points for later review
- **Telegram Command Center Readiness**
  - architecture and settings are prepared for Telegram-first orchestration of voice workflows

## Voice-Agent Architecture

NitiVox.AI uses a coordinated multi-agent voice pipeline:

1. **STT Agent**
   - converts live call audio into text
   - supports English, Hindi, and Hinglish-style conversations
2. **Conversation Agent**
   - understands caller intent
   - generates contextual replies during live calls
   - handles follow-up questions instead of acting like a one-way message relay
3. **Safety / Verifier Agent**
   - reviews outgoing replies
   - avoids fabricated certainty and risky unsupported claims
4. **Call Intelligence Agent**
   - summarizes completed calls
   - extracts key ideas spoken by the contact
   - stores the result for later retrieval
5. **Memory Agent**
   - retrieves prior memory notes and call summaries
   - feeds useful context into current conversations

## Supported Roles / Personas

Role-aware behavior can be configured for AI-led calls:
- supportive companion
- coach / guide
- professional assistant
- partner-style agent
- other relationship-aware voice styles

## Pages

- `/` - landing page
- `/login` - login / signup / guest demo / Google auth
- `/dashboard` - **Voice Console**
- `/chat` - **Intelligence Hub**
- `/escalation` - **Agent Lab**
- `/reset-password` - password reset flow

## Main API Surfaces

- `/api/auth`
  - signup/login/logout
  - guest login
  - forgot-password and password reset
- `/api/oauth`
  - Google auth flows
- `/api/contacts`
  - contact create/list/update/delete
- `/api/voice`
  - outbound AI voice call flows
  - Twilio voice webhooks
  - live turn handling
  - inbound AI companion handling
- `/api/nitivox`
  - bootstrap data for voice-first pages
  - settings updates
  - research-call launch
  - research synthesis
  - voice memory CRUD/query
  - smart-gap ticket flows
  - call log retrieval and deletion

## Data Models Used by the New Product

- `User`
- `Contact`
- `VoiceRelayCall`
- `VoiceMemoryNote`
- `VoiceGapTicket`

## Guest Demo Mode

Guest mode is supported for demos:
- guests can explore the interface without creating an account
- data is kept in temporary session memory only
- guest data is deleted on logout
- live telephony is blocked for guest users

## Environment / Integrations

The platform is designed to work with:
- MongoDB
- Twilio
- STT / TTS integrations
- LLM provider
- Google auth
- SMTP mail
- Telegram integration

## Product Direction

This repository is now aligned to a **voice-only / voice-first** NitiVox.AI experience.
Older listener-marketplace and escalation-hub behavior has been removed from the active product surface and replaced with:
- Voice Console
- Intelligence Hub
- Agent Lab
- Research Calls
- AI Body Double
- Smart Gap Handling
- Voice Memory and Call Intelligence
