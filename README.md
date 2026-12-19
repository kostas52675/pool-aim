# Pool Aim

Live-camera aiming helper for pool, in the browser. Open the page on a phone, allow the camera,
tap the object ball and the pocket. The page finds the cue ball and the cue stick and shows the
ghost ball, the contact point, and whether the stick is on the right line.

Files: `vision.js` (cloth mask, ball and stick detection), `shot.js` (shot geometry),
`app.js` (camera, tracking, HUD), `index.html`, `style.css`.

The angle is an estimate from a single camera; the table tilt comes from the phone's motion
sensor. Pot chance and power are rules of thumb, not measurements.
