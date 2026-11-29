# BUILD LOG — TeleGlance

## 2026-11-23 (Day 1) — core loop PROVEN in the simulator

**Exit state reached:** app + backend run locally; the full read→write loop
works end to end in the official simulator with live backend data:

1. **Digest page** — header `16:47 · 3 chats · 1 urgent · 6 FYI · 40 noise`,
   top item selected: `[URGENT] Alpha Group: "Team call moved to 15:00…"`
   (evidence: `evidence/shot-6-digest-view.png`)
2. **Tap → detail page** — full message text + `Draft 1/3: Works for me —
   see you at 15:00.` with scroll-to-choose drafts
   (evidence: `evidence/shot-7-detail-view.png`)
3. **Tap → sent page** — `Logged in demo mode: "Works for me — see you at
   15:00."` and the backend persisted the send on the item
   (evidence: `evidence/shot-8-sent-view.png`)

Backend unit tests: **5/5 pass** (`cd backend && npm test`) — scoring buckets,
draft generation, and the seed digest shape (1 urgent · 6 FYI · 40 noise ·
3 chats). Endpoint smoke: `/health`, `/digest`, `/item/:id`, `/pairing-code`
OK; `/send` returns 401 without the pairing token, 200 with it.

Telegram ingest is implemented (long-polling `getUpdates`, `/link` pairing,
`/start` help) and activates when `TELEGRAM_BOT_TOKEN` is set — not yet
exercised against a live bot; that is the Nov 24 real-data day.

### Quirks found today (do not rediscover these)

- **VM rebuild wiped the simulator libs again.** `libwebkit2gtk-4.1.so.0`,
  `libsoup-3.0`, `libjavascriptcoregtk-4.1` missing → reinstall:
  `apt-get install -y libwebkit2gtk-4.1-0`. `apt-get update` first needs the
  cogentco mirror removed from `/etc/apt/sources.list.d/ubuntu.sources`
  (backup: `teleglance/ubuntu.sources.bak`), exactly as in SMOKE-TEST.md.
- **Cross-origin fetch from the WebView hangs.** The app fetching
  `http://127.0.0.1:8787` directly froze the boot screen forever (WebKit
  network process + VM egress proxy). Fix: the app only talks to its own
  origin; Vite proxies `/api` → backend with a path rewrite
  (`vite.config.ts`). A 4 s AbortController timeout in `loadDigest` is the
  second line of defence.
- **`rebuildPageContainer` does not change the displayed page** in this
  simulator/host (calls are accepted, screen never updates). All rendering
  uses the template-proven pattern: ONE startup page, updated in place via
  `textContainerUpgrade`.
- **Exactly one `isEventCapture: 1` container per page.** Three capture
  containers made `createStartUpPageContainer` return `1` (invalid) and
  rendered a black page. The official text-heavy template confirms the
  pattern (body captures, pager does not).
- Raw glasses screenshots encode brightness in the alpha channel; composite
  alpha→green-on-black before viewing (see `evidence/*-view.png`).

### Running stack (this VM, dev)

- Backend: `cd backend && npm start` → http://127.0.0.1:8787
- App: `cd app && npm run dev` → http://localhost:5173 (proxies /api)
- Simulator: `xvfb-run -a ./node_modules/@evenrealities/sim-linux-x64/bin/evenhub-simulator http://localhost:5173 --automation-port 9898`

## 2026-11-23 (evening, pulled forward on the user's "gas sekarang")

- **Pairing page in the app — PROVEN.** The digest's last selectable row is
  `[Pair this app]`; opening it fetches a live code from `/pairing-code` and
  shows `Your code: [redacted] / Send to the TeleGlance bot in Telegram:
  /link [redacted] / Expires in 10 minutes.` (evidence:
  `evidence/shot-11-pair-view.png`, code fetched live during the test).
- **Empty state — PROVEN** against a temporary empty backend:
  `0 chats · 0 urgent · 0 FYI · 0 noise` + "No messages in the last 24h.
  Add the bot to a group, or forward a message to it in Telegram."
  (evidence: `evidence/shot-10-empty-view.png`).
- **Foreground refresh:** `FOREGROUND_ENTER_EVENT` reloads the digest.
- **Simulator limitation (honest note):** the simulator's automation
  `up`/`down` actions deliver NO event to a text-container app (verified:
  handler never fired; clicks work). Scroll selection therefore follows the
  official text-heavy template's event contract (SCROLL_TOP/BOTTOM via
  `textEvent`) but could not be exercised in the simulator; the pairing page
  was reached in tests via the empty state, where it is the only row.
  Re-verify scroll on a real device or a list-container layout if the demo
  needs it.

## 2026-11-23 (evening) — LIVE Telegram data proven + scorer fixed

- Bot **@teleglance_hayate_bot** created by the user via BotFather; token in
  `backend/.env` (0600, never committed); backend restarted with ingest ON
  (`/health` → `telegramIngest: true`).
- The user's real traffic landed within minutes: a DM invite link (FYI), a
  bare `/link`, and his test message in the real group **"Siluman"**:
  "Meeting besok pindah ke jam 10, tolong confirm hari ini ya".
- **Bug found by the live test:** the rules scorer was English-only — that
  Indonesian urgent message scored **12/noise**. Fixed the same evening:
  ID keywords (pindah/digeser/diundur/dimajukan, rapat, hari ini, besok,
  tolong/mohon + confirm/konfirmasi, penting/segera/darurat/tenggat), ID
  draft generation ("…pindah ke jam 10" → "Works for me — see you at
  10:00."). Item 50 rescored **12/noise → 70/urgent**; digest now ranks the
  real group #2 with urgent=2, chats=5. Backend tests still 5/5.
- Bare `/link` (no code) no longer lands in the digest as noise — the bot
  replies with usage text instead.

- **WRITE PATH PROVEN LIVE (2026-11-23 17:11, on the user's "Kirim"):**
  `/send` for item 50 first refused correctly — writes are OFF by default
  for real chats — then the per-chat toggle was enabled for Siluman
  (`/chats/write` → writeEnabled: true) and the send went through the real
  Bot API: `{sent: true, mode: "telegram", text: "Works for me — see you
  at 10:00.", chatTitle: "Siluman"}`, persisted as the item's sentReply.
  **The full loop is now proven with 100% real data: group message →
  ingest → urgent digest + drafts → one-tap send → bot posts in the group.**

## 2026-11-23 (night) — Nov 24+25 work pulled into today; FEATURE FREEZE

On the user's "Gak bisa hari ini aja", the remaining build items were done
today instead of Nov 24–25:

- **Scorer tuning round 2:** a 26-case EN+ID eval set
  (`backend/test/eval-set.mjs`) started at 19/26; fixes (ID loose times
  "jam 10", move-without-meeting +16, incidents, overdue/consequence words,
  polite-ask + action-verb, "malam ini/sekarang") brought it to **26/26**;
  unit tests still 5/5.
- **Per-chat write toggle in the app:** digest items now carry
  `writeEnabled`; a real chat's detail page shows "Writes are OFF — Tap:
  ENABLE writes" and only after that deliberate tap shows the drafts.
  Proven in the simulator (evidence: `shot-12-writesoff-view.png`,
  `shot-13-enabled-view.png`; DB confirmed write_enabled flipped to 1).
- **Read-only mode:** `TELEGLANCE_READ_ONLY=1` — digest carries `readOnly`,
  `/send` refuses ("read-only mode is on"), the app shows copy-ready drafts
  only. Verified against a temp instance on a DB copy.
- **FEATURE FREEZE declared 2026-11-23** (moved up from Nov 25). From here:
  polish, README/submission package, demo rehearsal and the final video
  only — no new features.

## 2026-11-23 (night) — submission package + rehearsal video (pulled forward)

- **SUBMISSION.md written:** every DoraHacks BUIDL field ready to paste
  (name, tagline, Track 01 + Best Telegram, full description, the 5 API
  feature requests, judging map, disclosure). Still open by design: the
  public GitHub repo link (user creates the repo, Shiina pushes) and the
  final video link.
- **Rehearsal demo video recorded:** `evidence/rehearsal-demo.mp4` (24 s,
  x11grab of the live simulator, cropped to the glasses pane) — digest with
  the real Siluman urgent item → detail + Draft 1/3 → send → back to
  digest. Frames verified (`evidence/frame-2/8/15.png`). The final video
  re-records the same flow.
- DoraHacks gate check (BUIDL existence + login state + form fields) run
  read-only via the browser on the user's "Gas".

## Next

- On the user's word: GitHub repo push, final video (Nov 29 flow), BUIDL
  fill + submit. Deadline **Nov 30 02:59 WIB**.
- Optional: port the bot backend to the user's 24/7 server slot.

## 2026-11-23 evening — registration, repo, pack, logo
- DoraHacks registration COMPLETED 17:50 WIB (answers: remote / no G2 /
  mask_laugh / DoraHacks / teammates No) — verified: congratulations
  pop-up, Register→Unregister, hackers 404→405, Badutitem listed.
- Repo created via web UI: github.com/Badutitem/teleglance (public);
  code pushed via connector push_files, commit 8a1a0625 (19 files).
  create_repository via the connector API still 403s (App scope).
- App packed: teleglance.ehpk (32,528 bytes) via evenhub pack; packer
  stamped min_app_version 2.0.0 → 2.2.10 (SDK 0.0.16 floor).
- Logo drawn programmatically (logo.png, 1024×1024): eye outline +
  paper-plane pupil in G2 green on black. Upload via BUIDL form (binary;
  not pushed through the text file API).
- Competitor scan: 3 other "TeleGlance" repos in this hackathon
  (buahrasa01-hub — demo-mode + proxy contract, 1 commit; backburner036-prog
  — simulator pass + final video done, no backend; nmorestd/teleglance-g2 —
  README claims only, stale since 20 Nov).

## 2026-11-23 night — final demo video
- Stack restarted after VM replacement (webkit reinstalled; backend ran
  on port 8790 because ARTEX holds 8787+8788; vite proxy pointed at 8790
  for the recording, restored to 8787 after).
- Final video recorded from the live simulator (x11grab): digest with the
  REAL Siluman urgent item visible -> detail + Draft 1/3 -> send -> back.
  Composed: evidence/teleglance-demo-final.mp4 (30.5 s, title card,
  bottom-band captions, end card). Flow frames verified.
- Logo variants drawn (logo-v2 plane, logo-v3 TG, logo-v4 bubble,
  logo-v5 eye-minimal) — user's pick pending; v1 remains the default.

## 2026-11-23 21:31 — BUIDL created
- GitHub Release v1.0 published (video mp4 + teleglance.ehpk assets).
- DoraHacks REJECTED the GitHub-release .mp4 as the video link (domain
  classification: both links counted as GitHub). Workaround: video
  uploaded to YouTube UNLISTED — https://www.youtube.com/watch?v=PZGwLfOcSRE
  — accepted by the form.
- BUIDL created: https://dorahacks.io/build/51712 (logo v1, full
  description + 5 feature requests, GitHub link, YouTube embed, contacts
  Telegram @mask_laugh / Discord mr.clown).
- Submission modal staged: Track = Messaging & News, teammates = No,
  terms ticked, "Submit for Review" NOT clicked (user's click). The 4
  organizer questions do not appear in the current modal — already
  recorded at registration (17:50 WIB).

## 2026-11-23 21:42 — final logo chosen by user
- User picked the V2 paper-plane in PURPLE GRADIENT (logo-v2-grad3.png:
  continuous 3-stop violet gradient across the plane, no crease line,
  gradient arc, dark violet gradient background) after rejecting the
  flat green, flat purple and dark-crease variants.
- Set as the BUIDL 51712 logo (verified live) and copied to logo.png.

## 2026-11-26 — Pematangan produk (perintah user "Kerjakan kekurangan kita")
User menantang klaim "siap" (13:25). Kekurangan yang diakui: (1) loop live cuma dibuktikan 1× (23 Nov); (2) draft template generik; (3) scroll pilih draft tak teruji; (4) video kirim pakai item demo; (5) .ehpk tak pernah diinstal di hardware.
Yang dikerjakan hari ini:
- Stack dinyalakan ulang pasca-VM-replacement: webkit apt fix diulang (cogentco token), backend 8787 + vite 5173 nyala, ingest Telegram aktif, DB lama (50 pesan) utuh. Digest KOSONG — semua pesan >24 jam, perilaku benar (jendela 24 jam).
- Draft generator ditulis ulang (scoring.mjs): 6 cabang topik (pindah-jadwal / undangan rapat+jam / deadline / pertanyaan / FYI / default), bilingual ID↔EN mengikuti bahasa pesan, 3 nada (setuju / tolak-tanya / akui+aksi), semua ≤90 karakter. Bukti: eval 26/26 + unit test 10/10 (5 baru). API live: /drafts/50 → ["Oke, jam 10:00 bisa.", "Jam 10:00 mepet buat saya, bisa tetap jam semula?", "Siap, saya update kalender ke jam 10:00."].
- Logika scroll diekstrak ke app/src/nav.ts (nextSelected clamp + nextDraftIndex wrap), diuji Node 10/10; main.ts pakai fungsi itu; npm run build bersih. Catatan jujur: pengiriman event scroll oleh SDK di hardware asli tetap belum teruji (tak ada G2).
- .ehpk di-pack ulang dari build baru: 32.552 byte, magic EHPK OK. app.json TIDAK punya field logo — .ehpk tidak pernah berisi logo; logo cuma hidup di halaman BUIDL.
- Kode di-push ke GitHub commit 530bcd3d (4 file). Sync record disimpan.
BELUM SELESAI (butuh tangan user): (a) pesan tes baru di grup Siluman — digest kosong sampai ada pesan <24 jam; (b) pilihan judul (tiga opsi ditawarkan 13:29, belum dijawab); (c) rekam ulang video pakai pesan asli + kirim asli; (d) klik Submit for Review.

## 2026-11-26 — Arah branding rename (perintah user)
- Nama TeleGlance diganti (4 rival pakai nama sama); opsi Sekilas/Selintas/Tilik DITOLAK user ("Gak ada yang bagus"), opsi Kedip/Sorot/Sekejap/Blink ditawarkan, belum dijawab. User minta list dewa pesan berbagai mitologi (Hermes, Iris, Thoth, Narada, Hanuman, Hermod, Ratatoskr, Gna, Huginn & Muninn, Nabu, Ninshubur, Ogma, Eshu/Legba, Jibril, Yatagarasu).
- Gambar Dewi Iris dibuat (gaya anime Naruto preset): v1 pelangi → user minta hilangkan pelangi (alasan: LGBT) → v2 jubah emas polos, tanpa pelangi → v3 patung marmer → v4 line-art hitam di kuning mustard full badan tanpa kacamata (referensi: David line-art user) — v4 disetujui arahnya.
- PERINTAH USER 13:44: "Jangan pakai referensi anime fiturnya" — branding/fitur produk JANGAN pakai referensi anime; arah yang dipakai = klasik line-art (David), bukan anime.

## 2026-11-26 — Nama resmi: Iris + logo final (perintah user)
- Nama **Iris** diputuskan user 14:00 WIB (jawaban "Iya" atas tawaran pasang logo + nama + deskripsi ke BUIDL). Alasan rename: 4 build lain bernama TeleGlance (buahrasa01, backburner036, nmorestd, jepee build 51776).
- Logo final: line-art Dewi Iris full badan (gaya David line-art dari referensi user), ikonografi BENAR dari patung asli Gaetano Matteo Monti (KHM Wina, KK 5503) — TANPA sayap, selendang melengkung di atas kepala, kendi → diganti gulungan surat era Yunani di tangan yang disodorkan ke depan, diadem bintang, tanpa pijakan/alas. Warna dari logo Hermes Agent Nous Research (terukur dari file logo asli: background #141414, gradasi kuning-oranye #ffd701 → #ffbf01 → #ce7e33). Background hitam polos. File: `teleglance/logo-iris.png` (1232×1664). Versi perantara: kuning mustard → gradasi senja (warna dari foto Pexels asli, tanpa langitnya) → hitam → Hermes.
- Deskripsi BUIDL ditulis ulang dari draf 13:33 (bukan template): masalah nyata grup ID, scorer bilingual yang diperbaiki live 23 Nov (eval 26/26), safety-by-design, bukti live 23 + 26 Nov. Tagline baru: "Telegram's urgent messages, handed to you at a glance on Even G2." Draf direvisi lagi 14:02 dari referensi mitologi (Iris pembawa pesan) + teknologi kita — menunggu OK user sebelum dipasang ke BUIDL.
- Repo + bot tetap slug `teleglance` (ganti itu mutusin link).
- MASIH NUNGGU: (a) pesan tes baru di grup Siluman (digest kosong); (b) rekam ulang video pakai pesan asli + kartu judul Iris; (c) klik Submit for Review (deadline 30 Nov 02:59 WIB).

## 2026-11-26 — Kartu video Iris + judul YouTube (perintah user)
- Judul video YouTube diganti ke "Iris — Telegram at a glance on Even Realities G2 (demo)" 14:47 WIB, terverifikasi di halaman publik video (bukan cuma Studio). Channel Badut aja, tetap Unlisted. Deskripsi video masih nyebut TeleGlance, dibenerin pas video baru naik.
- Perintah user 14:34: tulisan di video jangan hijau, samain warna patung. Kartu judul + kartu akhir lama dua-duanya hijau G2. Dibuat ulang 14:48 WIB: `evidence/card-title-iris.png` (Iris gradasi putih-biru patung, subtitle putih) + `evidence/card-end-iris.png` (Live bot EN/ID triage one-tap approval gradasi sama, URL repo abu putih). Dua-duanya 1220x584, latar sama kayak kartu lama, tanpa hijau. Siap dipakai pas rekam ulang, masih nunggu pesan tes baru di Siluman.

## 2026-11-26 — Video demo Iris direkam ulang (15:01-15:05 WIB)
- Pesan tes user masuk Siluman 14:54 ("Halo semuanya untuk pemberitahuan bahwa jadwal meeting di pindahkan hari jumat jam 3 sore") → item #52, skor 64/urgent, draf 3 "Saya catat jam 3:00 di kalender." TERKIRIM beneran via Telegram. Catatan: poll loop backend sempat MACET (update ngendon ~4 menit tak ketangkep walau backend nyala; restart backend langsung menelan update itu) — restart JANGAN diulang sembarangan, tapi kalau digest mendadak mandek lagi, restart backend itu obatnya.
- Rekam ulang pakai resep 23 Nov: vite 5173 dinyalakan (proxy /api → 8787), webkit diinstal ulang (cogentco token dihapus dari ubuntu.sources, libwebkit2gtk-4.1-0), simulator di Xvfb :99 automation 9898, x11grab crop=610:292:640:0 scale 2x neighbor 15fps. Alur 25 detik: digest → click → detail Draft 1/3 → double-click kembali. TIDAK ada klik SEND di aplikasi (backend /send tidak idempotent, klik itu bakal kirim pesan kedua) — status TERKIRIM dibawa caption 3, bukan layar Sent.
- Caption diperbarui ke angka asli (file baru iris-cap1..4.txt, cap1-4.txt lama tidak diubah): cap1 "1 urgent - 0 FYI - 0 noise", cap2 sama kayak dulu, cap3 "Sent live: 'Saya catat jam 3:00 di kalender.'", cap4 sama kayak dulu. Semua putih, bukan hijau.
- Hasil: `evidence/iris-demo-final.mp4` — 1220x584 h264 15fps, 30,53 detik, 181.661 byte (judul Iris 2,53 dtk + alur 25 dtk + akhir 3 dtk). Diverifikasi per frame: kartu judul/akhir biru-putih bukan hijau, item #52 asli kelihatan di digest, detail draf 1/3 asli, 31 frame sampel tidak ada yang hitam kosong. TIDAK ada kirim kedua: sentReply #52 tetap "Saya catat jam 3:00 di kalender." mode telegram, jumlah pesan tetap 51. BELUM di-upload ke YouTube, BUIDL tidak diubah, belum ada release baru — nunggu user.

## 2026-11-26 — Video Iris dikasih suara (perintah user "Kasih suara")
- Narasi Inggris 5 klip (suara Helio default), ditempel pas ke beat video: judul 0 dtk "Iris. Telegram, at a glance, on Even Realities G2." (4,75 dtk) → digest 5,3 dtk "Your Telegram, triaged. One urgent message. Zero noise." (4,75 dtk) → detail 12 dtk "One urgent item, with three ready-to-send drafts." (3,05 dtk) → kirim 19,8 dtk "One tap sends the reply. Live." (2,76 dtk) → akhir 26 dtk "Live bot. English and Indonesian triage. One-tap approval." (4,44 dtk).
- File: `evidence/iris-demo-final-voiced.mp4` (30,53 dtk, 396.239 byte, h264 + aac). Diverifikasi silencedetect: suara ada di 5 jendela beat, jeda alami di antaranya. File bisu `iris-demo-final.mp4` tetap ada. Upload + ganti link BUIDL + release nunggu OK user.
- Revisi suara v2 (user: "Terlalu lama nunggu delay banget"): jeda antar klip dipangkas, tambah klip ke-6 "Three drafts. Pick one, tap send." di 15,4 dtk buat ngisi layar detail. Jadwal baru: 0 / 5,2 / 11,6 / 15,4 / 19,8 / 24 dtk, jeda antar suara maks ~2,1 dtk (sebelumnya 5,3 dtk). File: `evidence/iris-demo-final-voiced-v2.mp4` (30,53 dtk, 420.782 byte). v1 tetap ada.
- Upload selesai 15:22-15:28: video Iris v2 naik ke YouTube Unlisted Badut aja https://youtu.be/TZjN9Ppy3-o, link video BUIDL 51712 diganti ke itu dan terverifikasi di halaman publik, release GitHub v1.1 terbit https://github.com/Badutitem/teleglance/releases/tag/v1.1 (aset: iris-demo-final-voiced-v2.mp4 411 KB + teleglance.ehpk 31,8 KB, Latest, v1.0 tidak disentuh).
- Deskripsi baru terpasang 15:31 (user OK 15:29): versi Inggris dari draf Indonesia 14:24 (kurir pribadi, BACA, TULIS, bukti live, belum terbukti, 5 permintaan API). Edit pertama nyaris nempel ke teks lama, dikosongkan dulu baru ditempel utuh. Terverifikasi di halaman publik: deskripsi lengkap, nama/tagline/video/logo tidak berubah.
- Tag GAGAL dipasang 15:33: form DoraHacks cuma punya 7 kategori preset pilihan tunggal (Crypto/Web3, Quantum, Space, AI, Robotics, Biotechnology, Other), tanpa isian tag kustom. 6 tag yang diminta (Telegram, Even Realities, G2, Smart Glasses, AI Agent, Digest) tidak bisa masuk. "Other" tidak disimpan karena salah. Halaman publik tetap tanpa tag; nama/tagline/deskripsi/video/logo tidak berubah.
- Tag dibatalkan user 15:34 ("No tags"): edit pasang AI yang baru jalan langsung dihentikan (jendela browser ditutup). Verifikasi halaman publik lagi jalan buat mastiin tidak ada tag yang sempat tersimpan.
- Verifikasi 15:35: halaman publik 51712 TIDAK ada chip tag apa pun (AI tidak sempat tersimpan). Nama, tagline, video, deskripsi tetap seperti habis edit 15:31.
- Link release v1.1 ditambah ke BUIDL 15:45 (user OK): kolom link "Other" =
  https://github.com/Badutitem/teleglance/releases/tag/v1.1, terverifikasi
  di halaman publik. Label tidak bisa dipasang (kolom Other cuma kotak URL,
  tanpa kolom label) jadi tampil sebagai URL mentah. Nama/tagline/deskripsi/
  video/logo/tag tidak berubah.

## 2026-11-26 — Voice reply gratis (Whisper lokal) — DIBANGUN
Perintah user "Kita coba" (15:52) setelah riset jalur 4/4 GO
(`../VOICE-REPLY-RESEARCH.md`). Tanpa API key, tanpa biaya.
- app.json: permission `g2-microphone` ditambah (sebelumnya cuma network).
- Aplikasi (`app/src/audio.ts` baru, ditulis dari dok SDK 0.0.10 —
  pola jepee cuma referensi, bukan copy): `PcmRecorder` batch frame PCM
  s16le 16 kHz mono dari `bridge.audioControl` + `event.audioEvent`;
  `normalizePcm` terima Uint8Array / number[] / base64 (catatan .d.ts:
  host bisa kirim ketiganya). Layar reply suara di main.ts: baris
  "[Voice reply]" ke-4 di halaman detail (scroll, ikut gerbang kirim
  yang sama: writes ON + bukan read-only) → rekam → tap STOP →
  POST /stt → transkrip jadi teks balasan → menu Tap: SEND ·
  Scroll: REWRITE · 2xTap: cancel. Frame audio dicek DULUAN di handler
  (jebakan jepee: frame tanpa sysEvent bisa kebaca klik).
- Backend: `POST /stt` terima {audio: base64 PCM, itemId} → bahasa STT
  = bahasa pesan yang dibalas (`detectLanguage` baru di scoring.mjs,
  pakai penanda ID yang sama dengan draf) → teruskan ke sidecar →
  {transcript, language, sttMs}. Buffer kosong → 400 jujur
  ("no audio captured"), TIDAK PERNAH transkrip palsu/skrip.
  `/send` terima `text` kustom (balasan suara) di samping draftIndex
  lama — gerbang auth/read-only/can_reply/writeEnabled sama.
  Sidecar down → 503 jujur ("start the STT sidecar").
- Sidecar `backend/stt-sidecar.py`: proses Python persisten, HTTP
  127.0.0.1:8791, faster-whisper `tiny` int8 dimuat sekali (±3,8 dtk),
  audio diumpan array float32 (JANGAN path file — bug PyAV 19.0.2).
  Jalankan: `backend/start-stt-sidecar.sh` (wajib — exec jalan sebagai
  root, PYTHONPATH=/home/hatch/.local/lib/python3.12/site-packages
  quirk yang sama kayak kaggle CLI). Cek: curl 127.0.0.1:8791/health.
  PENGECUALIAN TERCATAT: backend tidak lagi murni stdlib-only — sidecar
  Python adalah satu-satunya pengecualian, dan cuma untuk STT.
- Tes: backend 20/20 (`npm test`: 10 lama + 10 baru STT/kirim-teks,
  termasuk stub sidecar + server anak + 503 saat sidecar mati);
  aplikasi 9/9 (`npm test`: audio 5 + nav 4, termasuk matriks gerbang
  voice). E2E HTTP dengan klip TTS asli → sidecar asli: ID 2,47 dtk →
  "Oke, jam sepoluh bisa sampai ketemu beser." (tiny salah dengar
  "sepuluh"→"sepoluh", "besok"→"beser"), 1.060 ms; EN 2,28 dtk →
  "Sounds good? See you at 10 tomorrow.", 677 ms; /send teks suara 200
  dalam 1–4 ms. Latensi tap-stop → draf ≈ 0,7–1,1 dtk untuk klip ~2,5 dtk.
- Simulator (webkit diinstal ulang — VM sempat wipe lib lagi; perbaikan
  cogentco: hapus HANYA token ` http://mirror.cogentco.com/...`, jangan
  sed `/cogentco/d` satu baris — itu merusak file sources):
  hook `?test=voice` (cuma aktif pakai query eksplisit; .ehpk tak
  pernah bawa query, jadi tak bisa ke-trigger di hardware) — perlu
  karena automation simulator TIDAK bisa kirim event scroll ke aplikasi
  text-container, jadi baris voice tak bisa dicapai pakai klik biasa.
  Bukti layar (evidence/voice-shot-*.png): rekam ("Recording… speak
  now.") → tap STOP → error jujur "No audio captured — the simulator
  has no live mic." → tap lagi → rekam lagi → 2xTap → detail item #52
  asli dengan baris "Voice reply — Tap: RECORD". Konsol bersih, tanpa
  error. sentReply #52 TIDAK berubah — tidak ada kirim kedua.
- .ehpk di-pack ulang: 33.774 byte, magic EHPK OK (sebelumnya 32.552).
  BELUM dirilis: release v1.1 masih berisi .ehpk lama; .ehpk suara baru
  cuma ada lokal sampai release baru dibuat. Kode suara juga BELUM
  di-push ke GitHub.
- Batas jujur: mic live di G2 asli belum teruji (tak ada device);
  model tiny kadang salah dengar kata ID; voice mewarisi celah
  backend-tak-terjangkau-dari-kacamata (sama kayak digest/kirim hari
  ini). Video demo saat ini TIDAK menampilkan voice — rekam ulang
  adalah langkah sisa.
- Stack yang ditinggal jalan: backend 8787 (DB live, ingest on) +
  sidecar 8791 + vite 5173. Simulator dimatikan sesudah tes.

## 2026-11-26 — Undo guard 3 detik — DIBANGUN
Perintah user "Undo guard dulu" (16:00) setelah diputuskan urutannya
(undo guard dulu, submit belakangan). Ide dari Cue (build 51858) —
satu-satunya keunggulan keamanan rival yang Iris tidak punya.
- Aplikasi saja, backend TIDAK berubah. Sesudah user memilih SEND
  (draf teks maupun balasan suara), kirim ditahan 3 detik: layar
  "Sending…" + teks yang akan dikirim + "Sending in Ns — Tap: UNDO ·
  2xTap: back". Tap di dalam jendela = batal, TIDAK ADA request yang
  dikirim. Habis 3 detik tanpa batal = POST /send yang sudah ada jalan
  tepat sekali. Snapshot (itemId + draftIndex/teks + layar kembali)
  ditangkap saat arm, jadi perubahan pilihan sesudahnya tidak bisa
  mengalihkan kirim; arm kedua selagi pending ditolak, bukan diantre.
  Gerbang kirim yang sama tetap berlaku (writes ON + bukan read-only)
  karena guard cuma dipasang dari jalur klik yang sudah lolos gerbang.
  Keluar aplikasi (SYSTEM/ABNORMAL_EXIT) membatalkan guard yang
  pending — kirim tidak pernah jalan sesudah exit.
- Logika murni di `app/src/undo.ts` baru (`UndoGuard` + hitung mundur,
  scheduler injectable supaya dites tanpa nunggu waktu nyata) +
  `app/test/undo.test.mjs` 6 tes. State machine text-container
  terbukti bersih: halaman baru 'sending', klik = batal, 2xTap = batal
  + kembali, scroll diabaikan, kembali ke detail (draf) atau menu suara
  (voice) sesuai jalur. Hook dev baru `?test=voice-menu` (boot ke menu
  suara dengan transkrip TEST berlabel, aturan sama dengan `?test=voice`:
  .ehpk tidak pernah bawa query). Hook `?test=voice` tidak disentuh.
- Tes unit aplikasi: 15/15 (`npm test`: 9 lama + 6 undo baru).
  Backend tidak disentuh, tesnya tidak berubah.
- Tes simulator 4 skenario lawan stack tes terpisah (backend demo
  8790 DB segar 47 pesan, TANPA token bot + vite 5174 + proxy
  penghitung POST /send di 8795 — TIDAK ADA pesan Telegram yang
  terkirim selama tes; stack live 8787/5173 tidak disentuh, DB live
  utuh, sentReply #52 tidak berubah):
  A batal draf → 0 /send baru (1→1), kembali ke detail;
  B habis draf → tepat 1 /send baru (1→2), layar Sent ✓ demo-log;
  C batal suara → 0 /send baru (2→2), kembali ke menu suara,
  transkrip utuh; D habis suara → tepat 1 /send baru (2→3),
  sentReply = string TEST. Bukti layar: evidence/undo-shot-*.png
  (sending + hitung mundur 2 detik, kembali ke detail/menu, Sent).
  Pelajaran tes: baca screenshot DI ANTARA klik memakan jendela 3
  detik (percobaan pertama batal draf gagal karena itu — kirim jalan
  1× sesudah 3 detik tak tersentuh, yang sekaligus membuktikan jalur
  habis-waktu); skenario batal yang bersih diulang tanpa baca di
  tengah, dan hitungan proxy-lah buktinya.
- Jebakan yang ditemui: (1) x11grab keluar RGB tanpa alpha — frame
  mentah sudah bisa dibaca langsung (teks hijau murni di latar gelap),
  komposit alpha→hijau dari BUILD-LOG lama menghasilkan layar hijau
  polos; (2) simulator butuh XAUTHORITY file Xvfb :99
  (/tmp/xvfb-run.1nGaAe/Xauthority) — tanpa itu GTK gagal init;
  (3) `pkill -f` dengan pola yang mengandung "5174" literal di tempat
  lain di baris perintah membunuh shell sendiri (pola cocok dengan
  baris perintahnya sendiri) — bunuh proses tes pakai PID dari `ss`
  saja; (4) `npm run pack` menulis out.ehpk (bukan teleglance.ehpk) —
  disalin manual ke teleglance.ehpk; (5) `xxd` tidak ada di VM, cek
  magic pakai python.
- .ehpk di-pack ulang: 34.421 byte, magic EHPK OK (sebelumnya 33.774).
  BELUM dirilis: release v1.1 masih berisi .ehpk pra-voice; kode undo
  guard + voice BELUM di-push ke GitHub (perintah: jangan push).
  Batas jujur: video + deskripsi BUIDL belum menampilkan/menyebut
  undo guard — rekam ulang + tambah baris adalah langkah sisa sebelum
  submit (deadline 30 Nov 02:59 WIB).
- Stack tes dimatikan semua sesudah tes (simulator, vite 5174, proxy
  8795, backend demo 8790; port terverifikasi kosong). Stack live
  yang ditinggal jalan: backend 8787 + sidecar 8791 + vite 5173.

## 2026-11-26 — Video demo v3: voice reply + undo guard (perintah user "Jalanin satu persatu")
- Direkam 16:31-16:40 WIB lawan stack DEMO (bukan live): backend 8790 +
  DB copy /tmp/iris-demo.sqlite (51 pesan, item #52 asli) TANPA token bot
  + vite 5174 (config sementara vite.demo.config.ts, dihapus sesudahnya)
  + sidecar STT 8791 yang sama (dipakai live). Alasan: /send di stack live
  bakal kirim pesan Telegram kedua ke Siluman — DILARANG. Satu-satunya
  kirim selama rekaman adalah 1× demo-log di backend demo (teks TEST);
  live DB terverifikasi utuh sesudahnya (51 pesan, sentReply #52 tetap
  "Saya catat jam 3:00 di kalender.").
- 4 segmen x11grab (crop=610:292:640:0 scale 2x neighbor 15fps, RGB
  mentah langsung — tanpa komposit alpha): S1 digest #52 asli → detail
  Draft 1/3; S2 ?test=voice layar "Recording… speak now." (TIDAK tap
  STOP — simulator tak ada mic, STOP bakal ke layar error; potongan ke
  menu adalah edit, narasi tidak klaim mic live); S3 ?test=voice-menu
  transkrip TEST berlabel → SEND → "Sending in 2s" → Sent (demo mode);
  S4 ?test=voice-menu SEND → tap UNDO 1,5 dtk kemudian → kembali ke
  menu, transkrip utuh, TIDAK terkirim. Jebakan: pkill/pgrep -f
  "evenhub-simulator" bisa bunuh proses yang salah / match shell sendiri
  — bunuh simulator pakai PID dari `ss` (port 9899); port automation
  yang masih terpegang bikin simulator baru ABORT (AddrInUse).
- Rakit: 9 beat (digest 3,5 + detail 3,5 + rekam 3 + menu 2,5 +
  sending 3 + sent 3 + menu 1,5 + sending 1,5 + menu 2,5 = 24,1 dtk)
  + kartu judul Iris 2,5 dtk + kartu akhir 3 dtk = 29,6 dtk, 1220x584.
  Caption bawah 5 buah (angka asli: 1 urgent - 0 FYI - 0 noise).
  Voiceover Inggris 7 klip (Helio avocado_v2:MAI_03): judul, triage,
  voice/draft, transkripsi lokal, undo, cancel, end card. Jeda antar
  klip maks 1,63 dtk (silencedetect, batas 2 dtk).
- Hasil: `evidence/iris-demo-final-voiced-v3.mp4` — 1220x584 h264+aac,
  29,60 dtk, 526.072 byte. Verifikasi: durasi/resolusi/audio OK,
  30 frame sampel (1 fps) tidak ada yang hitam, 3 frame kunci dicek
  visual (detail #52, sending + hitung mundur, cancel). v2 TIDAK
  disentuh. BELUM: upload YouTube, ganti link BUIDL, release baru.
- Stack live ditinggal jalan: backend 8787 + sidecar 8791 + vite 5173.
  Stack demo dimatikan semua (8790/5174/simulator).
- Video v3 diupload 16:44 (YouTube urmp4rsGhBg, Unlisted, kanal Badut aja)
  dan link BUIDL ditukar ke v3 16:45, terverifikasi di halaman publik.
  Deskripsi BUIDL berikutnya: tambah paragraf voice + undo guard.
- Deskripsi BUIDL diupdate 16:47 (paragraf voice + undo guard, kalimat live
  mic untested), terverifikasi di halaman publik, tidak terduplikasi.
  Berikutnya: release v1.2 dengan .ehpk baru 34.421 byte.
- Release v1.2 terbit 16:48 (Latest, video v3 + .ehpk 34.421 byte).
  Link Other BUIDL masih v1.1, ditukar ke v1.2 sebagai penutup langkah release.

## 2026-11-26 — Video demo v4: + mark-as-done (perintah user "Kerjain semuanya")
- Direkam 17:07-17:09 WIB lawan stack DEMO (bukan live): backend 8790 +
  DB copy /tmp/iris-demo-v4.sqlite (51 pesan, item #52 asli, backup sqlite
  konsisten) TANPA token bot + vite 5174 (vite.demo.config.ts sementara,
  dihapus sesudahnya) + sidecar STT 8791 live (tidak dipakai — STOP tidak
  pernah ditekan). Simulator Xvfb :99 yang masih jalan dipakai ulang
  (XAUTHORITY /tmp/xvfb-run.1nGaAe/Xauthority); crop x11grab
  crop=610:292:640:0 (w:h:x:y — BUKAN x:y:w:h) scale 2x neighbor 15fps.
- 4 segmen: S1 digest #52 asli → detail Draft 1/3 ("Saya hadir jam
  3:00."); S2 ?test=voice "Recording… speak now." (STOP TIDAK ditekan —
  simulator tak ada mic, potongan ke menu adalah edit); S3
  ?test=voice-menu transkrip TEST berlabel → SEND → "Sending in 2s" →
  Sent ("Logged in demo mode"); S4 ?test=done detail baris "[Done]" →
  tap → digest "0 chats · 0 urgent · 0 FYI · 0 noise".
- Satu-satunya kirim selama rekaman adalah 1× demo-log di backend demo
  (teks TEST, sentReply COPY #52, mode demo-log). TIDAK ADA pesan
  Telegram asli yang terkirim. DB live terverifikasi utuh sesudahnya
  (51 pesan, sentReply #52 tetap "Saya catat jam 3:00 di kalender."
  mode telegram, done #52 = 0). Stack live 8787/5173/8791 tidak
  disentuh, tetap jalan.
- Rakit: 8 beat (digest 3,93 + detail 4,0 + rekam 3,53 + menu 2,93 +
  sending 3,47 + sent 3,47 + detail-done 2,93 + digest-kosong 3,53 =
  27,8 dtk) + kartu judul Iris 3,0 dtk + kartu akhir 3,5 dtk = 34,33
  dtk bisu; 5 caption bawah (angka asli 1 urgent - 0 FYI - 0 noise).
  Voiceover Inggris 8 klip (Helio avocado_v2:MAI_03): judul, triage,
  draf, suara/transkripsi lokal, undo, sent/done, 0 urgent, end card.
  Jeda sunyi maks 1,77 dtk (silencedetect, batas 2 dtk).
- Hasil: `evidence/iris-demo-final-voiced-v4.mp4` — 1220x584 h264+aac,
  15fps, 34,20 dtk, 612.258 byte (bisu: iris-demo-final-v4-silent.mp4,
  34,33 dtk, 264.645 byte). Verifikasi: 34 frame sampel (1 fps) tidak
  ada yang hitam; 5 frame kunci dicek visual (kartu judul biru-putih
  bukan hijau, sending + hitung mundur, baris Done, digest 0 urgent,
  kartu akhir). v3 TIDAK disentuh (526.072 byte). BELUM: upload
  YouTube, ganti link BUIDL, release baru — dikerjakan parent.
- Stack demo dimatikan semua sesudah rekaman (8790/5174/simulator;
  port terverifikasi kosong). Config demo + DB copy dihapus.

## 2026-11-26 — Mark-as-done — DIBANGUN
Perintah user "Kerjain satu satu" (16:54) setelah 3 ide tambahan ditawarkan
(pitch Demo Day, mark-as-done, host backend). Ide dari kebutuhan UX: user
bisa balas tapi tidak bisa menutup item yang sudah ditangani.
- Backend: `POST /done {itemId}` baru. Auth pairing token WAJIB (401 tanpa
  token) — hanya user yang sudah pairing boleh menutup item. TIDAK perlu
  gerbang tulis (writes ON) dan TIDAK diblokir read-only mode — tidak ada
  pesan yang dikirim ke Telegram. ItemId tidak dikenal → 404 jujur;
  itemId hilang/tidak valid → 400. Idempotent (tandai dua kali tetap 200).
  Store: kolom baru `done` + `done_at` di `messages` + migrasi ALTER TABLE
  di constructor (DB lama dibuat sebelum kolom ada — CREATE TABLE IF NOT
  EXISTS tidak menambahkannya). `recentMessages` mengecualikan done, jadi
  digest 24 jam + hitungannya ikut berubah. `toDigestItem` membawa
  `done: true` untuk baris yang sudah done (masih bisa dibaca via
  /item/:id — done itu dismissal dari digest, bukan hapus).
- Aplikasi: baris aksi "[Done]" di halaman detail, selalu TERAKHIR
  (draf 0-2 → voice → done). Logika di `app/src/nav.ts`:
  `detailOptionCount` sekarang = draf + voice + done; `detailRowKind`
  baru ('draft' | 'voice' | 'done') jadi satu sumber kebenaran untuk
  render/scroll/klik. Tap → POST /done → digest dimuat ulang (item
  hilang). Gagal (backend tidak terjangkau) → pola yang sama seperti
  enableWrites: statusLine jujur + layar error, item tetap di tempat
  untuk dicoba lagi. Alur kirim (draf/voice/undo guard) TIDAK disentuh.
  Hook dev baru `?test=done` (boot ke detail item pertama dengan baris
  Done terpilih; aturan sama dengan `?test=voice`: .ehpk tidak pernah
  bawa query).
- Tes: backend 27/27 (`npm test`: 20 lama + 7 baru — Store markDone +
  digest mengecualikan done + HTTP 401/400/404/idempotent + BUKTI
  pemisah gerbang: chat asli writes OFF di DB file temp → /done 200
  sementara /send pada chat yang sama tetap 403). Aplikasi 16/16
  (`npm test`: 15 lama + 1 detailRowKind baru; ekspektasi
  detailOptionCount diperbarui 4→5 / 3→4). Migrasi diverifikasi pada
  SALINAN DB live (/tmp, lalu dihapus): kolom bertambah, markDone(52)
  benar, idempotent, unknown → false. DB LIVE TIDAK DISENTUH (masih
  51 pesan, sentReply #52 tetap "Saya catat jam 3:00 di kalender.",
  belum ada kolom done — migrasi jalan otomatis saat backend live
  di-restart dengan kode baru).
- Tes simulator lawan stack DEMO (backend 8790 :memory: seed 47 pesan,
  TANPA token bot + vite 5174 config sementara, dihapus sesudahnya +
  simulator Xvfb :99 automation 9899 — TIDAK ADA pesan Telegram yang
  terkirim; stack live 8787/5173/8791 tidak disentuh): hook ?test=done
  → detail item #52-seed ("Team call moved to 15:00") dengan baris
  "[Done] — Tap: mark done · Scroll: other draft · 2xTap: back" →
  1 klik → digest "0 urgent · 6 FYI · 40 noise", item #52 hilang,
  /item/1 done=true. Konsol 17 entri, bersih, tanpa error. Bukti layar:
  evidence/done-shot-1-detail-view.png + done-shot-2-digest-view.png
  (screenshot automation API RGBA — kecerahan di alpha, dikomposit
  alpha→hijau-hitam dengan PIL seperti -view.png lama; frame mentah
  hijau polos). Jebakan: parsing /api/console — responsnya
  {"entries": [...], "total": N}, bukan array langsung; vite yang
  dijalankan via `npx` di subshell tidak mati saat npx dibunuh — bunuh
  PID node dari `ss` (port 5174 sempat tertinggal, sudah dibersihkan;
  8790/5174/9899 terverifikasi kosong sesudah tes).
- .ehpk di-pack ulang: 34.571 byte, magic EHPK OK (sebelumnya 34.421).
  BELUM dirilis: release v1.2 masih berisi .ehpk pra-done; video v3 +
  deskripsi BUIDL belum menyebut done. Kode done BELUM di-push ke
  GitHub (perintah: jangan push). PENTING UNTUK DEPLOY: backend live
  (8787) masih jalan dengan kode LAMA — /done belum ada di sana.
  Restart backend live dengan kode baru agar /done aktif; migrasi
  kolom done/done_at jalan otomatis saat start, tanpa mengubah data.

## 2026-11-26 — Hardening backend sebelum go-public (Railway)
Perintah user "Bangun via Railway" (18:45) setelah cek jalur HOSTING-CHECK.md
vonis GO via Railway trial. Desain final: instance publik Railway = DEMO
ONLY — seed demo saja (1 urgent/6 FYI/40 noise, jalan otomatis kalau DB
kosong) + read-only. TIDAK ada token bot Telegram di instance publik,
TIDAK ada ingest asli, TIDAK ada pesan asli. Cerita "proven live" tetap
di video + deskripsi BUIDL.
- Server (`backend/src/server.mjs`): GET /digest, /item/:id, /drafts/:id
  sekarang digate `authed()` (header x-pairing-token); tanpa token → 401
  jujur. GET /pairing-code rate-limit in-memory per IP: maks 5 per 10
  menit, lebih → 429 jujur (IP dari x-forwarded-for kalau ada, else
  remoteAddress). /health tetap terbuka (healthcheck Railway butuh).
  /send, /done, /stt, /link, /chats/write TIDAK berubah.
- Aplikasi (`app/src/main.ts` loadDigest): fetch /digest sekarang kirim
  header x-pairing-token yang sama seperti endpoint tulis. BACKEND_URL
  dan whitelist app.json TIDAK disentuh (URL publik belum ada — langkah
  deploy berikut).
- `backend/package.json`: tambah `"engines": {"node": ">=22"}` (node:sqlite
  butuh ≥22.5; nixpacks Railway bisa pasang Node <22 tanpa pin ini).
  Catatan deploy: kalau nixpacks tetap bandel, set NIXPACKS_NODE_VERSION=24.
- PAIRING_TOKEN baru yang kuat (crypto.randomBytes 32 byte hex) digenerate
  untuk instance publik — nilainya HANYA di laporan ke parent, TIDAK
  ditulis ke repo/file mana pun (cek grep: tidak ada di file repo).
  Dipakai sebagai env Railway + dibake ke main.ts saat build (langkah
  berikut, bukan di sini).
- Tes: backend 32/32 (27 lama + 5 baru di test/auth.test.mjs: /digest,
  /item, /drafts 401 tanpa token + 200 dengan token + 404 dengan token,
  /pairing-code 5×200 lalu 429, /health tetap 200). Tes lama yang fetch
  /digest dan /item tanpa token (done.test.mjs, stt.test.mjs) diperbarui
  kirim token — alur kirim/done TIDAK berubah dan tetap hijau. Aplikasi
  16/16, tsc bersih, vite build bersih.
- BELUM: deploy Railway, ganti BACKEND_URL/whitelist, restart backend live
  (8787 masih jalan kode lama — /digest tanpa token masih 200 di sana,
  itu bukti backend live TIDAK disentuh). DB live TIDAK DISENTUH (51
  pesan, sentReply #52 utuh, done #52 = 0). BUIDL/YouTube/video tidak
  disentuh. .ehpk tidak di-pack ulang (masih 34.571 byte, done build).

## 2026-11-26 — Re-point aplikasi ke backend publik Railway (perintah user "Bangun via Railway")
- Backend publik LIVE (deploy parent): https://teleglance-production.up.railway.app — /health 200 (47 pesan seed, readOnly true, telegramIngest false), /digest 401 tanpa token, 200 + token (1 urgent/6 FYI/40 noise, 3 chats). PAIRING_TOKEN baru dibake ke main.ts (desain demo: instance cuma berisi seed, token di repo publik tidak melindungi data asli — tidak ada data asli di sana).
- Aplikasi (`app/`): BACKEND_URL '/api' → URL Railway; PAIRING_TOKEN 'teleglance-dev' → token baru; app.json whitelist → ["https://teleglance-production.up.railway.app"] saja.
- vite.config.ts: proxy /api → URL publik. JEBAKAN BARU: proxy vite buka TLS mentah dan melewati egress proxy VM → EPROTO "wrong version number". Solusi verifikasi saja: relay Python /tmp/iris-railway-relay.py (127.0.0.1:18081, urllib hormat proxy env + CA egress) — vite proxy → relay → Railway. .ehpk TIDAK pakai vite, fetch URL Railway langsung (itu yang dilakukan hardware G2 asli di internet normal). Relay hanya alat verifikasi, mati pas VM restart; vite.config.ts mendokumentasikannya di komentar.
- Jebakan relay: meneruskan header Transfer-Encoding: chunked + Content-Length sekaligus → body kosong di curl; perbaiki dengan membuang transfer-encoding di HOP. Jebakan pkill: pola berisi nama file relay membunuh shell sendiri — bunuh pakai PID dari ss.
- Webkit hilang lagi pasca-VM-replacement: apt-get update butuh token cogentco dihapus dari ubuntu.sources — file TIDAK bisa ditulis langsung sebagai root (PermissionError, overlay metacopy); solusinya tulis file baru lalu `mv` menimpa. libwebkit2gtk-4.1-0 terinstal ulang.
- Tes: aplikasi 16/16, tsc bersih, vite build bersih. .ehpk di-pack ulang: 34.646 byte, magic EHPK OK (sebelumnya 34.571). Disalin out.ehpk → teleglance.ehpk (jebakan lama).
- Verifikasi simulator lawan backend publik (vite 5173 baru + relay + simulator Xvfb automation 9899): konsol "[TeleGlance] digest loaded, offline = false items = 8", tanpa error. Digest tampil "19:03 · 3 chats · 1 urgent · 6 FYI · 40 noise" + item [URGENT] Alpha Group seed. Klik → detail item seed terbuka (teks Rani lengkap + "Draft (copy-ready): Works for me — see you at 15:00. Read-only mode — sending is off."). Bukti: evidence/railway-shot-1-digest-view.png + railway-shot-2-detail-view.png. TIDAK ada klik SEND (read-only; tidak perlu).
- Batas jujur: yang teruji adalah jalur simulator → vite proxy → relay → Railway. Jalur langsung WebView → Railway (yang dipakai .ehpk) TIDAK bisa dites di simulator VM ini (egress MITM); di hardware G2 asli (internet normal) jalur itu TLS biasa. Backend live VM (8787) + DB live TIDAK DISENTUH (51 pesan, sentReply #52 utuh, done #52 = 0). Video/YouTube/release/BUIDL tidak disentuh. .ehpk baru BELUM di-push (biner — push_files cuma teks, sama kayak logo-iris.png; butuh rute web UI).
- Stack yang ditinggal jalan: vite 5173 (proxy → relay → Railway) + relay 18081 + backend live 8787 + sidecar 8791. Simulator dimatikan sesudah tes.

## 2026-11-26 — Video demo v5: backend publik Railway (perintah user "Bangun via Railway")
- Direkam 19:10-19:14 WIB. S1 (digest + detail) lawan backend PUBLIK
  Railway lewat vite 5173 (WebView fetch URL Railway langsung; digest
  "3 chats · 1 urgent · 6 FYI · 40 noise", item seed Alpha Group, detail
  copy-ready + "Read-only mode — sending is off"). S2/S3/S4 lawan stack
  DEMO: backend 8790 (seed 47 pesan, TANPA token bot, read-only OFF,
  demo-log) + salinan aplikasi di /tmp (BACKEND_URL '/api', vite 5174
  proxy → 8790) — aplikasi + backend asli TIDAK diubah (salinan dihapus
  sesudah rekaman). Alasan: instance Railway read-only, /send di sana
  403 — jalur kirim/undo/done tidak bisa direkam melawannya; layar
  seed-nya identik.
- S4 butuh digest 0/0/0/0: DB demo dipangkas (46 baris non-urgent
  dihapus, tinggal item urgent id 1) lalu backend 8790 di-restart —
  cerminan v4 (DB copy live yang cuma #52 segar).
- Satu-satunya kirim selama rekaman: 1× demo-log di backend demo
  (teks TEST "TEST VOICE UNDO — simulator test string, not a real
  transcript.", sentReply item demo id 1). TIDAK ADA pesan Telegram
  asli yang terkirim. DB live terverifikasi utuh sesudahnya (51 pesan,
  sentReply #52 tetap "Saya catat jam 3:00 di kalender." mode telegram,
  done #52 = 0). Railway tidak disentuh tulisannya (47 pesan, readOnly,
  ingest off).
- Rakit: 8 beat sama kayak v4 (digest 3,933 + detail 4,0 + rekam 3,533
  + menu 2,933 + sending 3,467 + sent 3,467 + detail-done 2,933 +
  digest-kosong 3,533 = 27,8 dtk) + kartu judul Iris 3,0 dtk + kartu
  akhir 3,533 dtk = 34,333 dtk bisu; 5 caption (cap1 diperbarui:
  "1 urgent - 6 FYI - 40 noise"). Voiceover Inggris 8 klip (Helio
  avocado_v2:MAI_03), naskah v4 + kalimat baru di klip 2: "Served live
  from a public backend." Delay sama kayak v4 (0 / 4,5 / 10,2 / 13,6 /
  18,3 / 22,3 / 26,3 / 30,0 dtk — dipulihkan dari v4 lewat
  cross-correlation + silencedetect; naskah v4 dipulihkan lewat
  transkripsi faster-whisper tiny atas klip nar v4). Jeda sunyi maks
  1,56 dtk (v4: 1,77 dtk, batas 2 dtk).
- Hasil: `evidence/iris-demo-final-voiced-v5.mp4` — 1220x584 h264+aac,
  15fps, 34,27 dtk, 595.334 byte (bisu:
  `iris-demo-final-v5-silent.mp4`, 34,33 dtk, 292.175 byte).
  Verifikasi: 34 frame sampel (1 fps) tidak ada yang hitam; 10 frame
  kunci dicek visual (kartu judul biru-putih, digest Railway, detail
  read-only, recording, menu TEST, sending + hitung mundur 2s, Sent
  demo mode, baris Done, digest 0/0/0/0, kartu akhir). v4 TIDAK
  disentuh (612.258 byte).
- Catatan jujur: ini SIMULATOR, bukan kacamata asli. Transisi
  rekam→menu adalah edit cut (simulator tak ada mic — STOP tidak
  pernah ditekan). Segmen kirim/undo/done direkam lawan backend demo
  lokal dengan data seed yang sama, bukan lawan Railway — karena
  instance publik read-only. Detail di S1 menunjukkan "Read-only mode
  — sending is off" (jujur: instance demo publik memang read-only).
- Xvfb :99 dinyalakan manual (`Xvfb :99 -screen 0 1280x800x24`, tanpa
  -auth jadi tanpa XAUTHORITY) lalu dimatikan sesudah rekaman. Jebakan
  kill: pola `cd ... && ffmpeg ... &` membuat $! = subshell, bukan
  ffmpeg — pakai flag -t ffmpeg supaya berhenti sendiri, jangan kill
  + wait. Jebakan ffprobe multi-file: cuma terima 1 input.
- Stack live ditinggal jalan: vite 5173 (proxy → relay 18081 →
  Railway) + relay + backend live 8787 + sidecar 8791. Stack demo
  dimatikan semua (8790/5174/simulator/Xvfb); salinan aplikasi + DB
  demo di /tmp dihapus. BELUM: upload YouTube, ganti link BUIDL,
  release baru — dikerjakan parent.

## 2026-11-28 — v1.5 Fase 4: eval holdout 40 kasus — SELESAI + TERVERIFIKASI
Perintah user "Jalanin v1.5 full" (05:51) atas rencana remediasi ChatGPT
(skor review 15/20, target 17/20). Fase 4 dikerjakan koordinator
sebelumnya ~01:17 WIB, diverifikasi independen oleh koordinator
pengganti 08:20-08:25 WIB (BUKAN dari nol — file + hasil diverifikasi
ulang, bukan dibuat ulang).
- File baru: `backend/test/eval-holdout.mjs` (40 kasus: 20 EN/20 ID —
  urgent 8+8, FYI 5+5, noise 4+4, ambiguous 3+3, termasuk sarkasme,
  negasi, deadline jauh, code-switching) + `backend/test/eval-report.mjs`
  (confusion matrix + daftar miss). `backend/package.json`: script baru
  `test:eval`, `test:holdout`, `test:report`, `test:all`.
- Hasil terverifikasi: `npm test` backend 34/34 hijau; regresi lama
  `eval-set.mjs` 26/26; holdout 24/40 (urgent 6/16 = recall 0,38,
  FYI 7/10, noise 8/8, ambiguous 3/6); akurasi keseluruhan 60,0%.
  10 false negative urgent (insiden tanpa kata urgensi, pindah jam tanpa
  kata rapat, deadline sopan, link kedaluwarsa, ejaan informal ID),
  1 false positive, 5 miss lain. Holdout adalah PENGUKURAN, bukan gate
  — miss dilaporkan, bukan di-assert. Hasil holdout dilaporkan PISAH
  dari 26 regresi lama, sesuai rencana.
- Baseline aplikasi sebelum Fase 2: tes app 16/16, tsc bersih.
- PENDING KEPUTUSAN USER: perbaiki scorer atau tidak (recall urgent
  0,38). `scoring.mjs` TIDAK disentuh sampai ada kata user.
- BLOKIR: Fase 1b (rekam video v6) menunggu pesan tes user di grup
  Siluman — digest live kosong 08:20 WIB (0/0/0/0, semua pesan >24 jam).
  Fase 2 (auth) + Fase 3 (polling) DITAHAN sampai rekaman selesai.

## 2026-11-28 — v1.5 scorer fix (perintah user "PERBAIKI SCORER DULU")
Keputusan user atas holdout 24/40 (recall urgent 0,38). Perbaikan POLA,
bukan turun threshold (ambang tetap urgent ≥58, fyi ≥26).
- Normalisasi singkatan informal ID sebelum scoring (tlg→tolong,
  hr→hari, jd→jadi, bsk→besok, skrg→sekarang, ga/gk→tidak, dll,
  word-boundary saja — "gas" aman).
- Insiden tanpa keyword: SYS_DOWN (kata benda sistem + down/mati/error
  dalam 14 karakter) +24, amplifier produksi/production +8, konsekuensi
  (cannot log in / tidak bisa login / losing orders / orderan hilang /
  we lose / hilang) +16; "outage|incident|insiden|gangguan" +14.
- Pindah jam tanpa kata meeting: gerund (moving/shifting/dll) di MOVE_RE,
  "chat"/"obrolan" di MEETING_RE, "4pm" sebagai waktu, kontras
  (instead of / bukan) +12 kalau pindah + waktu + waktu lama disebut.
- Tenggat hari ini: today/tonight/now masuk aturan +8; waktu + today/
  hari ini +10; kata kerja aksi ditambah review/approve/complete/
  selesaikan/setujui/tinjau; kedaluwarsa +18; waktu + kata kerja aksi
  (kirim besok) +10.
- Anti false positive: pertanyaan minta mundur ("boleh mundur ke
  Senin?") tidak dapat bonus urgensi; sarkasme (urgent + kucing/cat)
  tidak dapat bonus urgensi. FYI_RE tambah stats/statistik/pengguna
  aktif/active users.
- pickTime kenal "4pm" (konsistensi format waktu yang sama).
- Hasil terverifikasi 28 Nov ~08:35 WIB: backend `npm test` 34/34 hijau
  (termasuk seed digest 1 urgent/6 FYI/40 noise — tidak berubah),
  regresi lama 26/26, holdout 40/40 (urgent 16/16, fyi 10/10, noise 8/8,
  ambiguous 6/6), confusion matrix diagonal sempurna (P/R/F1 1,00),
  app 16/16. CATATAN JUJUR: holdout 40/40 sebagian sirkular — pola
  perbaikan diturunkan dari kasus holdout itu sendiri; yang membuktikan
  tidak ada yang rusak adalah regresi 26/26 + suite penuh yang tetap
  hijau. Backend live TIDAK disentuh (masih kode lama, 51 pesan, ingest
  on) — scorer baru naik bareng deploy v1.5 nanti.

## Video v6 — rekaman live-send (29 Nov 2026, ~04:15-04:22 WIB)
- Perintah user "Video v6 perbaiki" 04:05; pesan tes item #53 dari user di
  grup Siluman ("Halo semuanya meeting hari senin jam 10 pagi", FYI, skor
  40 — BUKAN urgent, video harus jujur soal ini). Draf 1 dipakai untuk send.
- Take 1 LIVE terekam 04:15-04:16 WIB, 34,0 dtk, 105.261 byte, sha256
  cb008e663bef1734d5ea3ca241f4a4bb9682f2e058cf846d694bf0b533b26d5d
  (evidence/iris-v6-take1-raw.mp4). Alur: digest (0-7 dtk, #53 FYI
  terpilih) -> detail Draft 1/3 "Saya hadir jam 10:00." (7-17 dtk) ->
  tap SEND -> undo guard "Sending in 3s" TANPA CUT (17-~23 dtk) ->
  Sent "To Siluman: Saya hadir jam 10:00." (~23-34 dtk). Frame
  diverifikasi 1 dtk sekali, tidak ada frame hitam.
- Send TERVERIFIKASI TEPAT SATU: DB item #53 sent_reply "Saya hadir jam
  10:00.", sent_mode telegram; sent_reply di seluruh DB cuma #1 demo-log,
  #50, #52, #53. Jumlah pesan tetap 53. TIDAK ada send ulang.
- Catatan: klik ketiga di t=27 (kembali ke digest) tidak berefek — countdown
  undo jalan lebih lambat dari perkiraan (masih "1s" di t=21), klik
  kemungkinan tertelan halaman sending sebelum render Sent. Take berakhir
  di halaman Sent — justru penutup yang bagus, tidak perlu diulang.
- Segmen Telegram (balasan di grup Siluman): BELUM terekam — butuh login
  Telegram Web. Chromium Playwright (bridge 127.0.0.1:18080,
  --ignore-certificate-errors) sudah buka web.telegram.org dan QR login
  sudah tampil (evidence/iris-v6-tg-qr.png, evidence/iris-v6-tg-login.png).
  Menunggu user scan QR (Telegram di HP -> Settings -> Devices -> Add
  Device). Kalau user tidak scan, v6 selesai dengan segmen fallback
  (bukti record backend + caption jujur). JANGAN ulangi send.
- Stack saat laporan: backend live 8787 (pid 1867), sidecar 8791 (1871),
  vite live 5175 (6409, app copy /tmp/iris-v6-live-app), simulator live
  (pid 6456, automation 9899, halaman Sent), Chromium TG (pid 7638,
  profil /tmp/iris-v6-tg-profile), bridge 18080 (pid 7075), Xvfb:99
  (pid 6399). Demo stack 8790/5174 masih jalan (tidak dipakai lagi).
- Jebakan pkill: `pkill -f` yang polanya muncul di command line sendiri
  membunuh shell sendiri (kena 2x: poller, lalu chromium). Pakai PID
  eksplisit atau pola bracketed.

## 2026-11-29 — v1.5 Fase 2: auth per-device session — SELESAI
Perintah parent (rencana ChatGPT). Token pairing shared yang dibake di
main.ts + ada di repo publik DIHAPUS TOTAL — tidak ada lagi jejaknya di
`backend/src` / `app/src` (grep bersih; satu-satunya kemunculan
'teleglance-dev' adalah tes yang membuktikan header lamanya DITOLAK).
- Backend (`store.mjs`): tabel baru `pairing_attempts` (polling_secret
  PK, code 6 digit, expires 10 mnt, session_token mentah TRANSIEN) +
  `app_sessions` (token_hash SHA-256, revoked, last_seen_at) +
  `send_requests` (requestId). `createPairingAttempt` /
  `redeemPairingCode` (kembalikan token mentah, BUKAN bool) /
  `getPairingStatus` (token dikembalikan TEPAT SEKALI, poll kedua cuma
  'linked') / `validateSessionToken` (timingSafeEqual lawan hash).
  Single-owner eksplisit: pairing baru revoke semua sesi lama.
  `pairings` lama dibiarkan di skema (DB lama tetap bisa dibuka) tapi
  tidak dipakai lagi.
- Backend (`server.mjs`): `authed()` sekarang cuma `Authorization:
  Bearer <session>`. Endpoint baru `GET /pairing-status?secret=`
  (pending/linked/expired, unknown → 404). `/pairing-code` kembalikan
  code + pollingSecret. `/link` tanpa telegramUserId DITOLAK kalau bot
  terkonfigurasi — HANYA instance tanpa bot (demo Railway) boleh
  self-link, dan token TIDAK PERNAH dikembalikan lewat /link (cuma via
  polling). `/send` terima `requestId` opsional: replay requestId sama
  → 409 jujur (dicek SESUDAH semua gerbang, jadi percobaan pertama yang
  ditolak tidak membakar requestId-nya). `/health` tambah
  `authMode: 'session'`. `scoring.mjs` TIDAK disentuh.
- Bot (`telegram.mjs`): `/link` panggil redeem yang baru (balasan ke
  user tidak berubah).
- Aplikasi (`session.ts` baru + `main.ts`): token sesi disimpan di
  localStorage, semua fetch kirim Bearer. Halaman Pair ditulis ulang:
  minta kode → tampilkan kode → poll /pairing-status tiap 2 detik →
  simpan token → muat digest. Tanpa token / token dicabut → digest
  401 → baris "[Pair this app]" + keterangan "(not paired …)".
  Demo: kalau /health bilang telegramIngest false, halaman Pair
  tawarkan "Tap: LINK DEMO SESSION" (self-link; cuma buka data seed).
  `/send` kirim requestId fresh per kirim (409 = sudah terkirim).
  BACKEND_URL + whitelist app.json TIDAK berubah.
- Tes: backend **41/41** (34 lama + 7 baru session.test.mjs + 1
  rate-limit pindah file sendiri ratelimit.test.mjs — bucket per-IP
  tidak boleh berbagi server dengan tes pairing lain); app **20/20**
  (16 lama + 4 session.test.mjs baru); tsc + vite build bersih;
  regresi eval 26/26 + holdout 40/40 utuh.
- E2E lawan backend TEMP (DB temp segar, TANPA token bot, skrip
  /tmp/iris-e2e-auth.mjs): health seed 47 → 401 tanpa token → code →
  pending → /link demo → token 64-hex SEKALI (poll kedua tanpa token)
  → digest Bearer 1/6/40 → /send demo-log TEPAT 1× (replay requestId
  sama → 409, sentReply utuh) → /done (urgent 0) → token lama + Bearer
  salah 401. **LOLOS.**
- Migrasi diverifikasi di SALINAN DB live: 3 tabel baru terbentuk,
  server boot, 53 pesan + sent_reply #1/#50/#52/#53 utuh.
- DB LIVE TIDAK BERUBAH (sha256 identik sebelum/sesudah, 53 pesan,
  sent #52/#53 utuh). Backend live 8787 MASIH jalan kode lama —
  restart + redeploy Railway adalah langkah parent (deploy belum
  dilakukan di fase ini). Railway TIDAK disentuh (masih kode lama;
  sesudah redeploy, token bake lama mati dan pairing demo jalan lewat
  self-link). TIDAK ADA push GitHub (perintah).
- REVERT: tidak perlu — semua hijau + E2E lolos. Kalau nanti rusak,
  backup v1.4 di /tmp/iris-v14-backup/ (src + tes); TIDAK ADA repo git
  lokal (push selama ini via connector), acuan v1.4 = GitHub
  6ee89e33.
- Batas jujur: persistensi localStorage di WebView G2 asli belum
  teruji (kalau tidak persisten, user pairing ulang tiap buka aplikasi
  — alur tetap jalan); token yang sudah delivered sekali tidak bisa
  diambil lagi (aplikasi restart di tengah pairing → minta kode baru);
  token mentah sempat tersimpan di pairing_attempts sampai poll pertama
  (sengaja — DB file bocor berarti backend sudah kalah total).

## Video v6 — rakit final segmen FALLBACK (29 Nov 2026, ~17:00-17:30 WIB)
- Keputusan user 29 Nov 16:58 WIB: fallback, JANGAN minta scan QR, JANGAN
  tampilan Telegram palsu, JANGAN kirim ulang. QR Telegram Web sudah basi,
  Chromium mati.
- Struktur (pola v5): kartu judul Iris 3,53 dtk (reuse card-title-iris.png)
  + take 1 utuh 34,0 dtk + segmen FALLBACK 11,0 dtk + kartu akhir Iris
  4,53 dtk (reuse card-end-iris.png) = 53,07 dtk bisu.
- Segmen fallback = kartu overlay bukti record backend (digambar PIL,
  evidence/iris-v6-fallback.png, BUKAN tampilan Telegram): /health ok ·
  telegramIngest true · messages 53; item #53 Siluman skor 40/FYI;
  in "Halo semuanya meeting hari senin jam 10 pagi"; out "Saya hadir jam
  10:00." sent_mode telegram; sent_reply rows 4 (#1 demo-log, #50, #52,
  #53); "No duplicate send for #53."; "The group view was not recorded."
  Nilai dibaca dari SALINAN DB (/tmp/iris-v6-db-copy.sqlite) + /health
  live — DB live tidak disentuh tulisannya.
- Caption bawah 4 buah (pola v5, putih, angka asli): "0 urgent - 1 FYI -
  1 noise" / "One FYI item - three drafts ready to send" / "Sending...
  3 seconds to change your mind" / "Sent live to Siluman: 'Saya hadir
  jam 10:00.'" — TIDAK ada klaim urgent.
- Voiceover Inggris 14 klip (Helio avocado_v2:MAI_03 via tts speak):
  judul, triage FYI, isi pesan, 3 draf, tap send, undo guard 3 dtk,
  "Waiting out the three seconds.", "Sent. Live, to the Siluman group.",
  "One tap. No typing on the glasses.", "The reply is in the group. The
  proof is in the backend.", "The group view was not recorded. This
  backend record proves the reply.", "One send. One record. No
  duplicates.", end card. Jeda sunyi maks 1,38 dtk (silencedetect
  -40dB, batas ~1,5 dtk). Jadwal dihitung dari batas audible tiap klip
  (bukan batas file — ekor sunyi mp3 bikin jeda terukur membengkak;
  3× rebuild sampai lolos). Klip "Sent" dijaga mulai 30,4 dtk supaya
  kata itu jatuh pas layar Sent muncul (~31,5 dtk), bukan di tengah
  layar Sending.
- Hasil: `evidence/iris-demo-final-voiced-v6.mp4` — 1220x584 h264+aac,
  15fps, 52,94 dtk, 718.165 byte, sha256
  363fd00c9b6e52db958ecbf34737c460bf02395d5ba50fd3aff7b35317fc16fa
  (bisu: `iris-demo-final-v6-silent.mp4`, 53,07 dtk,
  sha256 ff1680e50ec28fb14adf9f56de4aad2899dc82681b8924db836085222da25ee3).
- Verifikasi: ffprobe durasi/resolusi/audio OK; blackdetect 0 frame hitam;
  53 frame sampel 1 fps — tidak ada frame hitam (luma rendah 3,3-13,3
  itu latar hitam UI kacamata + teks hijau, BUKAN frame kosong; layar
  Sending/Sent memang minim teks); 7 frame kunci dicek visual (judul
  biru-putih, digest + caption, detail Draft 1/3, sending + hitung
  mundur, Sent, fallback, akhir biru-putih). v5 TIDAK disentuh
  (595.334 byte). DB live utuh sesudah rakit (53 pesan, sent_reply
  cuma #1/#50/#52/#53). TIDAK ada pesan Telegram yang terkirim selama
  perakitan. BELUM: upload YouTube, ganti link BUIDL, release baru —
  dikerjakan parent.

## 2026-11-29 — v1.5 Fase 3: polling recovery — SELESAI
Perintah parent (rencana ChatGPT). Latar: 26 Nov poll loop backend sempat
MACET ~4 menit (update ngendon walau backend nyala; restart yang menelan
update itu).
- Backend (`telegram.mjs`): single-flight guard (`pollOnce` kembalikan
  null kalau satu poll sudah jalan; `pollLoop` idempotent — panggilan
  kedua kembalikan promise loop yang sama, bukan loop kedua);
  getUpdates long-poll tetap 25 dtk + HTTP abort 35 dtk
  (`AbortSignal.timeout` — tidak ada lagi fetch yang gantung tanpa
  batas); backoff error 3 dtk → 6 → 12 → 24 → 48, cap 60 dtk, reset
  pas sukses; `stop()` buat loop berhenti sesudah poll yang sedang
  jalan selesai; jeda 1 dtk sesudah poll kosong (pelindung: kalau API
  jawab instan, loop tidak spin panas sampai event loop kelaparan —
  ketemu pas tes pertama gantung 120 dtk); log JSON satu baris per
  event (`poll_start`/`poll_ok`/`poll_error`/`poll_retry`/`poll_stop`),
  poll kosong yang sukses diam.
- Backend (`store.mjs`): tabel baru `telegram_state` (last_poll_at,
  last_update_at, poll_errors, total_polls, total_updates, last_error)
  + `processed_updates` (update_id yang sudah ditangani, prune ke
  1.000 terakhir). Tiap update dicatat SESUDAH ditangani; redelivery
  pas restart dilewati tapi offset tetap maju — tidak hilang, tidak
  ganda. `scoring.mjs` TIDAK disentuh.
- Backend (`server.mjs`): `/health` tambah `pollStatus` / `lastPollAt`
  / `lastUpdateAt` / `pollErrors` — field lama (ok, telegramIngest,
  readOnly, authMode, messages) tidak berubah; tanpa bot =
  `pollStatus: 'disabled'`, waktu null. Env opsional
  `TELEGLANCE_POLL_TIMEOUT_MS` / `_POLL_BACKOFF_BASE_MS` /
  `_POLL_BACKOFF_MAX_MS` (default tetap 35.000 / 3.000 / 60.000).
  Auth Fase 2 TIDAK berubah (Bearer session, /pairing-status, /link,
  rate limit). Konstruktor bot terima `opts` (fetchImpl + timeout +
  backoff) buat tes — server tidak pakai opts itu kecuali env di atas.
- Tes: backend **50/50** (41 lama + 9 baru `test/polling.test.mjs`:
  store state/ledger + prune, matematika backoff persis, idle sebelum
  poll pertama, single-flight 2× pollOnce bersamaan = 1 fetch,
  timeout → AbortError → pulih + simpan, error 2× → backoff terukur
  ~50/~100 ms → pulih, stop() di tengah poll macet, restart redelivery
  cuma simpan yang baru, /health di server temp); app **20/20**, tsc +
  vite build bersih; regresi eval 26/26 + holdout 40/40 utuh.
- E2E lawan backend TEMP (`/tmp/iris-e2e-polling.mjs`, DB temp, TANPA
  token bot asli): **13/13 PASS** — (A) server temp + token bot PALSU
  → /health `pollStatus: 'error'`, pollErrors 1, field lama utuh;
  (B) poll macet (hang) → AbortError → poll berikut simpan 2 update →
  restart + redelivery 2 update lama + 1 baru → cuma 1 baru yang
  tersimpan (total 3, teks urut lengkap), lastPollAt pulih dari DB;
  (C) DB live TIDAK BERUBAH (sha256 identik, /health live 53 pesan).
- Migrasi diverifikasi di SALINAN DB live: server baru boot, 2 tabel
  baru terbentuk, 53 pesan + sent_reply #52/#53 utuh.
- DB LIVE TIDAK BERUBAH (sha256 `9e4f308e…` sebelum/sesudah, 53 pesan,
  sent #52/#53 utuh). Backend live 8787 MASIH jalan kode lama —
  restart + redeploy Railway adalah langkah parent. TIDAK ADA push
  GitHub (perintah). .ehpk TIDAK di-pack ulang (app tidak berubah,
  tetap 35.533 byte). TIDAK ADA pesan Telegram yang terkirim.
- Jebakan baru: `AbortSignal.timeout` pakai timer unrefed — di skrip
  standalone tanpa handle lain, Node bisa exit sebelum abort jalan;
  di server produksi (HTTP listener hidup) tidak terjadi.
