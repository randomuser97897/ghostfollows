# Threads Follower Cleaner

Chrome-Extension zum Aufraumen deiner Threads-Follower-Liste. Entfernt defensiv Follower mit wenig eigenen Followern, inaktive Profile und private Profile.

## Features

- **Manuelles Sammeln**: Du scrollst durch deine Follower-Liste, die Extension sammelt automatisch alle Usernames
- **Intelligente Filterung**: Nur Follower die du nicht zurueckfolgst werden gesammelt
- **Verified-Liste**: Profile die den Check bestehen werden dauerhaft gespeichert und nie wieder geprueft
- **Inaktive Profile erkennen**: Profile ohne Threads und ohne Antworten werden erkannt
- **Private Profile erkennen**: Profile mit privatem Account werden erkannt
- **Menschliches Verhalten**: Zwischen den Checks werden Threads gelesen, geliked, der Feed gescrollt und die Aktivitaeten-Seite besucht
- **Persistent**: Gesammelte Follower und Einstellungen bleiben ueber Browser-Neustarts erhalten

## Installation

### 1. Extension herunterladen

Repository klonen oder als ZIP herunterladen:

```
git clone <repository-url>
```

### 2. In Chrome laden

1. Oeffne `chrome://extensions` in der Adressleiste
2. Aktiviere den **Entwicklermodus** (Schalter oben rechts)
3. Klicke auf **"Entpackte Erweiterung laden"**
4. Waehle den Ordner `threads-follower-cleaner` aus

### 3. Wichtig: Seite neu laden

**Nach der Installation oder nach jedem Update der Extension muss der Threads-Tab einmal mit `Strg + F5` neu geladen werden!** Erst dann wird das Content-Script der Extension in die Seite injiziert. Ohne Reload funktioniert die Extension nicht.

## Benutzung

### Step 1: Follower sammeln

1. Oeffne [threads.com](https://www.threads.com) und navigiere zu deinem Profil
2. Oeffne die Extension ueber das Puzzle-Icon in der Chrome-Toolbar (oder pinne sie fuer schnellen Zugriff)
3. Klicke **"Start Collecting"**
4. Oeffne deine Follower-Liste (klicke auf "X Follower" auf deinem Profil)
5. **Scrolle manuell durch die Liste** — die Extension zaehlt im Popup mit
6. Follower denen du zurueckfolgst ("Gefolgt") werden automatisch uebersprungen
7. Bereits verifizierte Profile werden ebenfalls uebersprungen
8. Wenn du genug gesammelt hast: **"Stop Collecting"**

Du kannst das Sammeln jederzeit unterbrechen und spaeter fortsetzen — die gesammelten Usernames bleiben gespeichert.

### Step 2: Follower bereinigen

1. Stelle die gewuenschten Optionen ein:
   - **Minimum follower count**: Follower mit weniger eigenen Followern werden entfernt (Standard: 10)
   - **Profiles between human actions**: Wie viele Profile pro Durchgang geprueft werden bevor die Extension "menschliches Browsing" simuliert (Standard: 1)
   - **Remove inactive profiles**: Profile ohne Threads und ohne Antworten entfernen
   - **Remove private profiles**: Private Profile entfernen
2. Klicke **"Start Cleaning"**
3. Die Extension arbeitet die gesammelte Liste ab:
   - Besucht jedes Profil
   - Prueft ob das Profil aktiv/privat ist
   - Liest die Follower-Zahl
   - Entfernt den Follower wenn die Kriterien erfuellt sind
   - Simuliert zwischen den Checks normales Browsing-Verhalten

### Menschliches Verhalten

Zwischen den Profil-Checks fuehrt die Extension zufaellige Aktionen aus, um normales Browsing zu simulieren:

- Threads lesen und Kommentare scrollen
- Posts im Feed liken (nur von Accounts denen du folgst)
- Feed scrollen und neu laden
- Aktivitaeten-Seite besuchen
- Eigenes Profil besuchen

### Verified-Liste

Profile die den Check bestehen (genug Follower + aktiv + oeffentlich) werden dauerhaft in einer "Verified"-Liste gespeichert. Bei zukuenftigen Sammel- und Cleaning-Sessions werden diese Profile automatisch uebersprungen. Das spart Zeit bei wiederholten Durchlaeufen.

## Einschraenkungen

- **Manuelles Scrollen noetig**: Threads blockiert programmatisches Scrolling im Follower-Modal. Du musst die Liste selbst durchscrollen
- **Chrome-Alarm-Minimum**: Chrome erzwingt ein Minimum von ~1 Minute zwischen Alarm-Zyklen. Die effektive Geschwindigkeit ist daher ca. 1-5 Profile pro Minute (je nach Batch-Groesse)
- **DOM-abhaengig**: Die Extension liest die Threads-Oberflaeche direkt. Bei groesseren Threads-Updates kann es sein, dass Selektoren angepasst werden muessen
- **Nutzungsbedingungen**: Automatisierung verstoesst gegen die Threads/Meta-Nutzungsbedingungen. Nutzung auf eigenes Risiko

## Deinstallation

1. Oeffne `chrome://extensions`
2. Finde "Threads Follower Cleaner"
3. Klicke auf "Entfernen"

## Technische Details

- **Manifest V3** Chrome Extension
- **Service Worker** (background.js) als Orchestrator
- **Content Script** (content.js) fuer DOM-Interaktion auf threads.com
- **chrome.alarms** statt setTimeout (ueberlebt Service-Worker-Neustarts)
- **chrome.storage.local** fuer persistente Datenhaltung

## Lizenz

MIT
