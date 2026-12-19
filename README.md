# Megacubo — Free IPTV & M3U Player

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-5-orange.svg?style=flat-square)](#contributors-)
<!-- ALL-CONTRIBUTORS-BADGE:END -->

<p align="center">
  <a href="https://megacubo.tv" target="_blank">
    <img src="https://static.megacubo.tv/icon-192.png" width="128" alt="Megacubo logo" />
  </a>
</p>

<p align="center"><em>Your favorite streams. One powerful player.</em></p>

Megacubo is a free, open-source IPTV and M3U player for Windows, Linux, macOS and Android. Organize playlists, live streams and radio in one place. The project has been developed since 2008 under the GPL-3.0 license. Megacubo does not sell or host channels; you choose the playlists and sources you use.

<p align="center">
  <a href="https://edenware.app/download/megacubo/windows?profile=home"><strong>Download for free</strong></a>
  · <a href="https://megacubo.tv/en/premium/">Explore Premium</a>
  · <a href="https://github.com/EdenwareApps/Megacubo/releases">GitHub Releases</a>
</p>

## See Megacubo

<p align="center">
  <img width="900" src="https://static.megacubo.tv/screenshots/megacubo-home-top.png" alt="Megacubo home screen with live streams and channel navigation" />
</p>

## What you can do

- Watch live streams and listen to radio from your M3U playlists or community sources.
- Browse compatible program guides (EPG) and organize favorites and viewing history.
- Keep a stream visible in the miniplayer while using other apps.
- Use Megacubo on Windows, Linux, macOS and Android.
- Premium adds live and scheduled recording, compatible video downloads, and casting to compatible TVs.

## Quick start

1. Choose your platform: [Windows](https://edenware.app/download/megacubo/windows?profile=home), [Android](https://edenware.app/download/megacubo/android), or [Linux and macOS](https://github.com/EdenwareApps/Megacubo/releases/latest); then install it.
2. Add an M3U playlist or choose an available community source.
3. Browse the guide or channel list and start watching.

For Linux and macOS packages, including separate Apple Silicon and Intel builds, see [GitHub Releases](https://github.com/EdenwareApps/Megacubo/releases/latest). Android APKs are available from the [official download page](https://edenware.app/download/megacubo/android).

## Megacubo Premium

Record live streams, schedule recordings, download compatible videos and cast to supported devices. The license is a one-time payment with no subscription; the free app remains available.

## Development

Megacubo is an Electron and Capacitor application. Use Node.js as specified by `.nvmrc`.

```bash
git clone https://github.com/EdenwareApps/Megacubo.git
cd Megacubo
npm install
npm run prepare
npm start
```

Build desktop packages with the matching platform script:

```bash
npm run build:electron:linux
npm run build:electron:win
npm run build:electron:mac
```

See the project [build notes](docs/LOCAL_BUILD_NOTES.md) and [user and developer documentation](https://edenwareapps.github.io/Megacubo/docs/introduction/).

## Community and support

- [Report a bug or request a feature](https://github.com/EdenwareApps/Megacubo/issues)
- [User guides and troubleshooting](https://edenwareapps.github.io/Megacubo/docs/introduction/)
- [Contact support](mailto:contact@megacubo.tv)
- [Contributing guide](https://edenwareapps.github.io/Megacubo/docs/contributing/)

## License

Megacubo is distributed under the [GNU General Public License v3.0](LICENSE).

---

# Star History

<!--
  Star History chart — uses a sealed_token (encrypted GitHub token) because GitHub
  restricted the stargazers endpoint. If the chart breaks, regenerate it at
  https://www.star-history.com/ -> "Show real-time chart on your README.md".
-->

<a href="https://www.star-history.com/?repos=EdenwareApps%2FMegacubo&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=EdenwareApps/Megacubo&type=date&theme=dark&legend=top-left&sealed_token=VBDYo6A4xqk1EXwysmDPPB5z9ThZqfFd0zGCaMuXH0jxCZl9aKSjPtQJInWb7ioWrlcZAj4Kkb9Pzq5T9DPLj_UNlanqKrCM1nrbSgEgflaQc-ZE3rdb84aoVrH0I0ele22KL_hClWarl7Nm109UA6SN06VxTXldSdzmIbM3Zx4Jr6TXKMXLgXclx6Eo" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=EdenwareApps/Megacubo&type=date&legend=top-left&sealed_token=VBDYo6A4xqk1EXwysmDPPB5z9ThZqfFd0zGCaMuXH0jxCZl9aKSjPtQJInWb7ioWrlcZAj4Kkb9Pzq5T9DPLj_UNlanqKrCM1nrbSgEgflaQc-ZE3rdb84aoVrH0I0ele22KL_hClWarl7Nm109UA6SN06VxTXldSdzmIbM3Zx4Jr6TXKMXLgXclx6Eo" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=EdenwareApps/Megacubo&type=date&legend=top-left&sealed_token=VBDYo6A4xqk1EXwysmDPPB5z9ThZqfFd0zGCaMuXH0jxCZl9aKSjPtQJInWb7ioWrlcZAj4Kkb9Pzq5T9DPLj_UNlanqKrCM1nrbSgEgflaQc-ZE3rdb84aoVrH0I0ele22KL_hClWarl7Nm109UA6SN06VxTXldSdzmIbM3Zx4Jr6TXKMXLgXclx6Eo" />
 </picture>
</a>

---

# Contributing

Big thanks to everyone who contributed to Megacubo.

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="20%"><a href="https://anasyaseen.com/"><img src="https://avatars.githubusercontent.com/u/72883250?v=4" width="80px;" alt=""/><br /><sub><b>Anas Yaseen</b></sub></a></td>
      <td align="center" valign="top" width="20%"><a href="https://github.com/tarteAuxPommes"><img src="https://avatars.githubusercontent.com/u/2378786?v=4" width="80px;" alt=""/><br /><sub><b>tarteAuxPommes</b></sub></a></td>
      <td align="center" valign="top" width="20%"><a href="https://github.com/taksssss"><img src="https://avatars.githubusercontent.com/u/26397391?v=4" width="80px;" alt=""/><br /><sub><b>Tak</b></sub></a></td>
      <td align="center" valign="top" width="20%"><a href="http://membaco.com/"><img src="https://avatars.githubusercontent.com/u/661617?v=4" width="80px;" alt=""/><br /><sub><b>Memba Co.</b></sub></a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

Please feel free to:
- open issues
- submit pull requests
- improve translations
- improve documentation
- contribute channel metadata
- report bugs
- suggest features
