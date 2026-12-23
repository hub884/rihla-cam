# Rihla Cam

Offline camera coach. Point the camera and it says what to fix, when to shoot, and whether the frame is a Story, a feed post, a carousel slide or a Reel clip. Includes 92 photo spots in Türkiye and Saudi Arabia, found by GPS.

Everything runs on the phone. There is no server and no API key.

## Put it on your phone

It is a static site. It must be served over HTTPS for the camera to work.

1. This repository is served by GitHub Pages (Settings, Pages, deploy from the `main` branch, root folder).
2. Open the URL on your phone, on Wi-Fi. Wait for "Ready for offline use" (about 50 MB).
3. iPhone: Safari, Share, Add to Home Screen. Android: Chrome menu, Install app.
4. Turn on airplane mode and open it again to confirm it works.

Local test: `python3 -m http.server 8765` then open http://localhost:8765.

## Files

- `app.js` camera, analysis, coaching rules, gallery
- `spots.js` the spot list (edit freely; `q` is coordinate confidence: V verified, R recalled, A approximate, U uncertain)
- `sw.js` offline cache. Change `VERSION` whenever you edit any file.
- `models/`, `vendor/mediapipe/` on-device vision (MediaPipe Tasks Vision, Apache 2.0)
