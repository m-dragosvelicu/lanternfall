# Lanternfall

Couch social deduction for 4 to 12 players. The TV is the host screen, every phone is a private controller.

## Play in 2 minutes (laptop plugged into the TV)

1. Install Node.js 18+ (https://nodejs.org).
2. In this folder: `npm install` then `npm start`.
3. On the laptop open `http://localhost:3000` and click **Create Room**.
4. Everyone joins the same Wi-Fi and scans the QR code on the TV.

If phones cannot reach the laptop, the Wi-Fi is isolating devices (common on guest networks) or the laptop firewall is blocking port 3000. A phone hotspot that everyone joins fixes the first.

## Play over the internet

Deploy to any Node host (Render, Railway, Fly): start command `npm start`, it reads `PORT`. Set `PUBLIC_URL=https://your-app.example` if the QR code shows the wrong address.

## Rules

- Mafia: 1 (4-6 players), 2 (7-9), 3 (10+). One Sheriff, one Doctor, a Jester from 5 players up, the rest Villagers.
- Night 30s: Mafia pick a victim (they see each other's picks live, can change them, and have a private whisper box), Doctor protects, Sheriff investigates. Everyone else taps "Keep watch" so hands give nothing away.
- Day 90s: argue out loud. The host can Skip to Vote.
- Vote 45s: tap a name to vote and tap another to move it. It closes when the host presses Final or the timer ends. More than half of the living must agree, or nobody goes.
- Town wins when the Mafia are gone. Mafia win when they equal or outnumber everyone else. The Jester wins alone if voted out.

Timers live at the top of `server.js` (`SECONDS`).
