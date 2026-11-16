# Talking to AGRO 360 from the phone's own assistant (Siri, Google Assistant, icon shortcuts)

The web app cannot listen in the background (no browser can), but the phone's own assistant can: it hears "Hey Siri" or "Hey Google" and **opens the app with what you said**. The app understands two address parameters (`apps/web/src/voice-link.js`):

| Address                                   | What happens                                                   |
| ----------------------------------------- | -------------------------------------------------------------- |
| `https://<your-app>/?ask=Low%20stock`     | The assistant opens, asks the question, and speaks the answer. |
| `https://<your-app>/?listen=1`            | The assistant opens and starts listening.                      |
| `https://<your-app>/?ask=<text>&listen=1` | The question is asked first.                                   |

Safety rules (enforced in code and tested): anyone can send a link, so the text is cleaned and limited to 300 characters; it is kept for 5 minutes and used once (sign-in may happen in between); a request that **changes data or the session** (add customer, record payment, sign out, yes/no) is only placed in the box and the person presses Send; and the server refuses any command tool for a turn that came from a link. Reading and asking work at once.

## iPhone / iPad (Siri) — one-time setup, about two minutes

1. Open the **Shortcuts** app, tap **+**, name the shortcut **Ask Agro** (that name is what you say).
2. Add the action **Dictate Text** (language: your choice; Hindi/Marathi/English are available).
3. Add the action **Text** with `https://<your-app>/?ask=` followed by the **Dictated Text** variable. Add the action **URL Encode** between them if the text may contain spaces (Shortcuts does this for URL actions, but encoding is safest).
4. Add the action **Open URLs**.
5. Say: **"Hey Siri, Ask Agro"**, then speak the question. Siri opens the app (the home-screen icon of the installed web app, or Safari) and the answer is spoken.

For fixed questions make one shortcut each, with the address ready, for example `https://<your-app>/?ask=Low%20stock` named **Agro low stock**.

## Android (Google Assistant) and the app icon

- Long-press the installed app's icon: **Ask the assistant**, **Today's sales**, **Low stock** (manifest shortcuts; Chrome and Edge on Android and desktop).
- Google Assistant: create a **Routine** whose action is **Open a web page** with the same address; the routine's spoken phrase is your command.

## What this is not

It is not an always-listening assistant inside the app, and it does not work from the lock screen. A real in-app wake word with the screen off needs a native app (Android: a foreground service; iPhone: App Intents, which needs a Mac, Xcode and an Apple developer account). That is a separate project and a decision for the owner.
