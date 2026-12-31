# Feedacky

Upload screenshots, pin numbered comments on them, and export the result as a prompt.

```sh
npm install
./dev.sh           # http://localhost:9013, restarts on changes
npm start          # http://localhost:4400
npm test
```

## Access keys

Nobody can see or add anything without a key.

- **Admin**: sign in with the admin email and the fixed admin key. The key is created on the first start in `data/admin-key.txt`. To choose your own (at least 16 characters), edit that file or set `ADMIN_KEY`, then restart. This signs everyone out.
- **Everyone else**: the admin creates a key per person under **Keys**. It is shown once. Revoking it blocks access immediately.

Anyone with a key can view, add, edit and delete all projects. Only the admin can manage keys.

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

Everything is stored in `data/`. The server only listens on your machine by default.
Setting `HOST=0.0.0.0` opens it to your network. Keys are then sent unencrypted unless you put HTTPS in front of it.

Settings: `PORT`, `HOST`, `DATA_DIR`, `ADMIN_KEY`, `ADMIN_EMAIL`.
