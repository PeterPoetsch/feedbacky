# Feedacky

Upload screenshots, pin numbered comments on them, and export the result as a prompt.

```sh
npm install
./dev.sh           # http://localhost:9013, restarts on changes
npm start          # http://localhost:4400
npm test
```

## Use

1. Create a project, then drop, paste or choose screenshots. Each upload from the project page is one session.
2. Click to set a numbered pin, or drag to draw a box. Type the comment next to it (Enter closes it, Shift+Enter adds a line).
3. **Download all** or **This screen** gives a zip with `review.md` and the annotated PNGs in `images/`. Unzip it into your code project and tell your assistant to follow `review.md`.
4. **Copy prompt** puts the comments (without images) on the clipboard.

## Keys

| Key | Action |
| --- | --- |
| ← → , Home, End | Change screen |
| G | Overview of all screens |
| + − , ⌘/Ctrl + scroll, pinch | Zoom |
| 0 / 1 / W | Fit screen / 100% / fit width |
| Scroll, Space + drag | Pan |
| Tab | Next comment |
| Del | Delete the selected comment |

## Data

Everything is stored in `data/`. There is no login, so the server only listens on your machine.
Setting `HOST=0.0.0.0` opens it to your network, where anyone can read and delete everything.

Settings: `PORT`, `HOST`, `DATA_DIR`.
# feedbacky
