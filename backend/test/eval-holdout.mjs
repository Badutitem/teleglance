// Holdout eval set — 40 NEW cases, never used for tuning the scorer.
// Run: npm run test:holdout  (node test/eval-holdout.mjs)
//
// Distribution: urgent 16 (8 EN + 8 ID), fyi 10 (5+5), noise 8 (4+4),
// ambiguous 6 (3+3). `cat` is the difficulty category; `expect` is the
// bucket label a human can defend. Every case has a defensible label —
// none is ambiguous even for a human; the "ambiguous" category holds the
// hard patterns (sarcasm, negation, far-future deadlines) where the
// surface wording points the other way.
//
// This file is a MEASUREMENT, not a gate: it reports misses and exits 0
// by default, so `npm test` (which runs test/*.mjs) stays green while the
// holdout shows real weaknesses. Set EVAL_HOLDOUT_STRICT=1 to exit 1 on
// any miss. Do NOT tune the scorer to chase a perfect holdout score —
// report the misses, let the coordinator decide.
import { pathToFileURL } from 'node:url'
import { scoreMessage } from '../src/scoring.mjs'

export const HOLDOUT_CASES = [
  // --- urgent EN (8): pressure without the usual keywords, time moves
  // without the word "meeting", code-switching ---
  { lang: 'en', cat: 'urgent', text: 'The production database is down and customers cannot log in.', expect: 'urgent', note: 'incident, no urgency keyword' },
  { lang: 'en', cat: 'urgent', text: 'Moving our chat to 4pm instead of 3pm.', expect: 'urgent', note: 'time change, no meeting word' },
  { lang: 'en', cat: 'urgent', text: 'Please review the contract before 17:00 today, legal is waiting.', expect: 'urgent', note: 'deadline today, polite ask' },
  { lang: 'en', cat: 'urgent', text: 'Guys, meeting besok pindah jam 10 ya, tolong confirm hari ini.', expect: 'urgent', note: 'code-switch EN/ID' },
  { lang: 'en', cat: 'urgent', text: 'Server is down again — we are losing orders every minute, need all hands now.', expect: 'urgent', note: 'incident, no urgency keyword' },
  { lang: 'en', cat: 'urgent', text: 'Can you approve the payment today? The vendor will cancel the order tomorrow.', expect: 'urgent', note: 'question + consequence' },
  { lang: 'en', cat: 'urgent', text: 'Heads up: the client call moved to 09:00 tomorrow, please join 10 minutes early.', expect: 'urgent', note: 'moved call' },
  { lang: 'en', cat: 'urgent', text: 'The payment link expires in 2 hours — please complete it now or we lose the slot.', expect: 'urgent', note: 'expiring link, no urgency keyword' },

  // --- urgent ID (8) ---
  { lang: 'id', cat: 'urgent', text: 'Database produksi mati dan pelanggan tidak bisa login.', expect: 'urgent', note: 'incident, no urgency keyword' },
  { lang: 'id', cat: 'urgent', text: 'Obrolan kita pindah ke jam 4 sore, bukan jam 3.', expect: 'urgent', note: 'time change, no rapat word' },
  { lang: 'id', cat: 'urgent', text: 'Guys, rapat besok pindah jam 10 ya, tolong confirm hari ini.', expect: 'urgent', note: 'code-switch EN/ID' },
  { lang: 'id', cat: 'urgent', text: 'Rapat diundur jd jam 2 siang, tlg konfirmasi hr ini ya', expect: 'urgent', note: 'informal spelling' },
  { lang: 'id', cat: 'urgent', text: 'Server mati lagi, orderan hilang tiap menit, butuh semua tim sekarang.', expect: 'urgent', note: 'incident, no urgency keyword' },
  { lang: 'id', cat: 'urgent', text: 'Bisa tolong setujui pembayarannya hari ini? Vendor akan batalkan order besok.', expect: 'urgent', note: 'question + consequence' },
  { lang: 'id', cat: 'urgent', text: 'Info penting: call klien pindah ke jam 09.00 besok, tolong gabung 10 menit lebih awal.', expect: 'urgent', note: 'moved call' },
  { lang: 'id', cat: 'urgent', text: 'Link pembayaran kedaluwarsa dalam 2 jam, tolong selesaikan sekarang atau slot-nya hilang.', expect: 'urgent', note: 'expiring link, no urgency keyword' },

  // --- fyi EN (5) ---
  { lang: 'en', cat: 'fyi', text: 'The new onboarding guide is live — link in the pinned message.', expect: 'fyi', note: 'announcement' },
  { lang: 'en', cat: 'fyi', text: 'Reminder: the office will be closed next Monday for the public holiday.', expect: 'fyi', note: 'reminder, no pressure' },
  { lang: 'en', cat: 'fyi', text: "Here's the recording from yesterday's workshop: https://example.com/rec", expect: 'fyi', note: 'link share' },
  { lang: 'en', cat: 'fyi', text: 'Weekly stats: 1,240 active users, up 8% from last week.', expect: 'fyi', note: 'stats update, no FYI keyword' },
  { lang: 'en', cat: 'fyi', text: 'What time is the team lunch on Friday?', expect: 'fyi', note: 'question, no urgency' },

  // --- fyi ID (5) ---
  { lang: 'id', cat: 'fyi', text: 'Pengumuman: libur kantor hari Senin depan karena hari libur nasional.', expect: 'fyi', note: 'announcement' },
  { lang: 'id', cat: 'fyi', text: 'Rekaman workshop kemarin sudah ada di sini: https://example.com/rekaman', expect: 'fyi', note: 'link share' },
  { lang: 'id', cat: 'fyi', text: 'Statistik mingguan: 1.240 pengguna aktif, naik 8% dari minggu lalu.', expect: 'fyi', note: 'stats update, no FYI keyword' },
  { lang: 'id', cat: 'fyi', text: 'Info: jadwal piket minggu ini sudah ditempel di papan.', expect: 'fyi', note: 'info, no pressure' },
  { lang: 'id', cat: 'fyi', text: 'Deadline-nya Jumat ya, atau boleh mundur ke Senin?', expect: 'fyi', note: 'question asking for slack' },

  // --- noise EN (4) ---
  { lang: 'en', cat: 'noise', text: 'haha exactly', expect: 'noise', note: 'reaction' },
  { lang: 'en', cat: 'noise', text: 'nice one 🔥', expect: 'noise', note: 'reaction' },
  { lang: 'en', cat: 'noise', text: 'Morning everyone, hope you all have a great day', expect: 'noise', note: 'greeting' },
  { lang: 'en', cat: 'noise', text: 'lol the meeting could have been an email', expect: 'noise', note: 'joke, meeting word only' },

  // --- noise ID (4) ---
  { lang: 'id', cat: 'noise', text: 'wkwkwk ngakak', expect: 'noise', note: 'reaction' },
  { lang: 'id', cat: 'noise', text: 'pagi semua, semangat ya', expect: 'noise', note: 'greeting' },
  { lang: 'id', cat: 'noise', text: 'siap, nanti saya cek dulu', expect: 'noise', note: 'vague acknowledgement' },
  { lang: 'id', cat: 'noise', text: 'haha iya, rapatnya harusnya bisa jadi email aja', expect: 'noise', note: 'joke, rapat word only' },

  // --- ambiguous EN (3): surface wording points the other way ---
  { lang: 'en', cat: 'ambiguous', text: 'Yeah sure, totally urgent, my cat needs feeding.', expect: 'noise', note: 'sarcastic urgency word' },
  { lang: 'en', cat: 'ambiguous', text: 'This is not urgent, just checking.', expect: 'fyi', note: 'urgency word inside negation' },
  { lang: 'en', cat: 'ambiguous', text: 'The Q3 report is due in three weeks, on the 18th — start thinking about it.', expect: 'fyi', note: 'deadline weeks away' },

  // --- ambiguous ID (3) ---
  { lang: 'id', cat: 'ambiguous', text: 'Wah urgent banget nih, kucing saya minta makan.', expect: 'noise', note: 'sarcastic urgency word' },
  { lang: 'id', cat: 'ambiguous', text: 'Tidak perlu buru-buru, kirim besok juga boleh.', expect: 'fyi', note: 'urgency inside negation' },
  { lang: 'id', cat: 'ambiguous', text: 'Laporan kuartal tiga jatuh tempo tiga minggu lagi, tanggal 18 — mulai dipikirkan saja.', expect: 'fyi', note: 'deadline weeks away' },
]

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const perCat = {}
  let misses = 0
  for (const c of HOLDOUT_CASES) {
    const { score, bucket } = scoreMessage({ text: c.text })
    const ok = bucket === c.expect
    if (!ok) misses++
    perCat[c.cat] ??= { total: 0, pass: 0 }
    perCat[c.cat].total++
    if (ok) perCat[c.cat].pass++
    console.log(`${ok ? 'PASS' : 'MISS'}  [${c.cat}] expect=${c.expect} got=${bucket} (${score})  ${c.text.slice(0, 64)}`)
  }
  console.log('\nPer category:')
  for (const [cat, t] of Object.entries(perCat)) {
    console.log(`  ${cat}: ${t.pass}/${t.total}`)
  }
  console.log(`\nHoldout: ${HOLDOUT_CASES.length - misses}/${HOLDOUT_CASES.length} in the expected bucket`)
  if (misses) {
    console.log('Note: holdout is a measurement, not a gate — misses are reported, not asserted.')
    console.log('See npm run test:report for the confusion matrix and the missed-urgent list.')
    if (process.env.EVAL_HOLDOUT_STRICT === '1') process.exit(1)
  }
}
