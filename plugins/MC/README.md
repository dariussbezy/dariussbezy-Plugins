# Music Controls

A music player above the YouBar for Spotify and, on Android, any music app.

- **Spotify** (Android and iOS): uses the Spotify account linked in Discord > Connections. Search, queue, shuffle and repeat. No app needed.
- **Any other music app** (Android only): install the Music Controls app (APK) from [Music-Controls](https://github.com/dariussbezy/Music-Controls) and follow its setup steps (notification access, then keep it running). The player then shows the song, artist and cover from whatever plays (YouTube Music, SoundCloud, Deezer, modded clients...). Only the buttons the app supports are shown. The app offers its own updates when a new version is out. The APK is not for iPhone.
- **Listening status** (optional, Android): shows Listening to the app that plays on your profile with the song, artist, cover and time. Choose Listening to, Playing or Watching, change the name and both lines (with {title}, {artist}, {album} and {app}), and hide the cover or the time bar.
- **Media apps** (Android): every app that played is listed in the settings. Hide one from the player, let it show in your status with its own name, or add an app by its package name. **Any media** lets every app that plays count, not only music apps.

The player docks above the YouBar with compact and expanded modes, animated waves and swipe to hide.

**Transparent** (Settings, Player, on by default): the card turns into a see-through player that shows the chat behind it, with a thin light edge, a soft top highlight and round translucent buttons. Pick the **Transparency** level: Low, Medium (default) or High (most see-through); the player text stays readable at every level. The card sits flush on the YouBar, without a bottom border or rounded corners, and works with the Transparent YOUBAR plugin to look like one surface. The settings previews show the look over a coloured backdrop. Turn the switch off for the classic solid card. The look lives in `js/transparent.ts`.
