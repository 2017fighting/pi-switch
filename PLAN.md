# PiSwitch

> **Status (2026-12-07): decided, not yet built.** The architecture below was superseded during wayfinding; the decisions of record are the [PiSwitch map](https://github.com/2017fighting/pi-switch/issues/1) and its nine linked tickets. Read the map's hand-off comment before this brief. What changed: server is **TypeScript on Bun** (not Rust) so `packages/protocol` is shared end to end; web client is a **Vite React SPA** (not Expo; iOS/Android later); there is **no `$` skill trigger** in pi's TUI (dropped); **no permission approvals** in pi-switch — plugins ask through the SDK; identity is a **machine → cwd → instance** tree; Cloudflare is **out of scope**. Vocabulary: `GLOSSARY.md`.

## 描述

Switch Devices. Keep Running.
Seamless Handoff for Pi
One Agent. Any Device. Zero Interruption.

主要功能就和hapi(/root/clone/hapi)一样
最想要的就是无缝切换控制权(本地和远端可以同时发送消息，两边的状态会同步，可以做到在本地让他实现某个功能，需要授权时，我在远端直接进行操作，然后它就继续工作)
第一版先不做ios和Android客户端，只要web，也不要推送功能
我们只支持pi就好

- 客户端client: web ios Android (参考/root/clone/paseo/packages/app，用expo构建)
- 服务端server: 负责展示webui，和pi插件进行通信，和client进行通信(最好用rust写，内置web构建结果)，不存储数据，每次打开时从pi那边同步状态
- pi插件package: 和server进行通信(文档/root/clone/pi/packages/coding-agent/docs/packages.md)

由于pi会安装各种插件，为了让各种插件能够正确转发并展示在客户端，我们提供一些sdk接口，让这些插件通过sdk进行接入
初期我们只做这个/root/clone/rpiv-mono/packages/rpiv-ask-user-question，fork一份这个，接入我们的sdk
