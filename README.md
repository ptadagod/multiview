# Multiview

Watch several YouTube videos and Twitch streams on one page at the same time. No account, no build step: it's plain HTML, CSS and JavaScript using YouTube's official IFrame Player API and Twitch's official embed.

## Use it online

Live at **https://ptadagod.github.io/multiview/** (GitHub Pages, updates on every push to `main`).

## Run it locally

YouTube and Twitch embeds need the page to be served over http(s), not opened as a `file://`. From this folder:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. Any static server works, for example `npx serve .`.

## Use it

- **Add videos:** paste one or more YouTube links (or 11-character video IDs) into the box and press **Add**. Several links can go in at once, separated by spaces, commas or new lines. Pasting one link into an empty box adds it straight away. Supported: `watch?v=`, `youtu.be/`, `/shorts/`, `/live/`, `/embed/`, `m.` and `music.` links. Start times (`&t=90` or `t=1m30s`) are kept.
- **Twitch:** live channels (`twitch.tv/name`), past broadcasts (`twitch.tv/videos/123…`, `?t=` start time kept) and clips (`clips.twitch.tv/…` or `twitch.tv/name/clip/…`). Channel tiles show a LIVE or Offline badge. Play, pause and mute all work on channels and videos; clips have their own controls only.
- **Bad links:** YouTube playlists and channel pages, Twitch site pages, other sites' links and malformed IDs get a message saying what's wrong. Videos that can't be embedded (private, removed, embedding disabled) show a notice on their tile with a link to open them on YouTube or Twitch.
- **Layout:** choose **Auto** or 1–5 columns. Fixed column counts step down on narrow screens, and phones show a single column.
- **Reorder:** drag a tile by its ⠿ handle (mouse or touch), use the ‹ › buttons, or focus the handle and press the arrow keys. Reordering doesn't reload or interrupt playing videos.
- **Remove:** ✕ on a tile, or **Clear all**.
- **Play / pause / mute all** control every loaded player together.
- **Saving:** the current grid and column choice are auto-saved in this browser's localStorage and come back when you reload. **Saved setups** lets you store named setups, load or delete them, and export or import them as a JSON file to move them to another browser.
- **Link to a grid:** `?v=ID1,ID2` adds those YouTube videos and `?twitch=name1,name2` adds those Twitch channels when the page opens.

## Files

- `index.html`: page structure
- `styles.css`: layout and theme (follows the system light/dark setting)
- `app.js`: link parsing, YouTube and Twitch players, layout, drag to reorder, storage
