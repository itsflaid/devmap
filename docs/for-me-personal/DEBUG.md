# Catatan Debugging DevMap

Terakhir diperbarui: 2026-12-04

Dokumen ini menyimpan masalah teknis yang pernah ditemukan selama development
DevMap. Tujuannya supaya penyebab, solusi, dan cara verifikasinya tidak perlu
dicari ulang ketika masalah serupa muncul.

## Format Catatan

Setiap catatan berisi:

- **Gejala**: error atau perilaku yang terlihat.
- **Akar masalah**: penyebab teknis sebenarnya.
- **Solusi**: perubahan yang dilakukan.
- **Verifikasi**: cara memastikan solusi bekerja.
- **Pelajaran**: aturan yang perlu diingat.

---

## 1. pnpm 11 Tidak Kompatibel dengan Node.js 18 dan 20

**Tanggal:** 2026-06-11

### Gejala

DevMap menargetkan Node.js 18, 20, dan 22, tetapi workspace memakai pnpm 11.
Konfigurasi ini berisiko gagal ketika GitHub Actions menjalankan Node.js 18 atau
20.

### Akar Masalah

pnpm 11 membutuhkan Node.js 22 atau lebih baru. Artinya, requirement DevMap
`Node.js 18+` bertentangan dengan package manager yang digunakan untuk install
dependency.

### Solusi

- Turunkan package manager workspace ke `pnpm@10.34.2`.
- Tambahkan field berikut pada root `package.json`:

```json
{
  "packageManager": "pnpm@10.34.2",
  "engines": {
    "node": ">=18"
  }
}
```

- Tambahkan `engines.node` pada package CLI dan web.
- Regenerasi `pnpm-lock.yaml` menggunakan pnpm 10.
- Hapus dependency pnpm 11 yang sebelumnya ikut tersimpan di lockfile.

### Verifikasi

```powershell
$env:CI="true"
npx pnpm@10.34.2 install --frozen-lockfile
npx pnpm@10.34.2 test:cli
npx pnpm@10.34.2 build:cli
npx pnpm@10.34.2 build:web
```

Frozen install, test CLI, build CLI, dan build web berhasil.

### Pelajaran

Requirement Node.js aplikasi harus cocok dengan requirement package manager.
Jangan hanya menguji versi Node yang sedang terpasang di komputer lokal.

---

## 2. `devEngines` Membuat Command npm Gagal

**Tanggal:** 2026-06-10

### Gejala

Command npm seperti berikut gagal sebelum mengakses registry:

```powershell
npm view devmap
```

Error yang muncul:

```text
EBADDEVENGINES
Invalid name "pnpm" does not match "npm" for "packageManager"
```

### Akar Masalah

Root dan package CLI memakai `devEngines.packageManager` yang memaksa package
manager bernama pnpm. Ketika command dijalankan melalui npm, npm menolak
melanjutkan proses.

Ini tidak cocok untuk package CLI yang nantinya dipasang dengan:

```powershell
npm install -g devmap
npx devmap
```

### Solusi

- Hapus `devEngines.packageManager`.
- Gunakan field standar `packageManager` hanya pada workspace root.
- Gunakan `engines.node` pada package yang akan dipublikasikan.

### Verifikasi

Pastikan npm tidak lagi berhenti karena `EBADDEVENGINES`.

### Pelajaran

Package yang akan dipublikasikan ke npm tidak boleh mewajibkan user memakai
pnpm. pnpm hanya kebutuhan development workspace.

---

## 3. GitHub Actions Windows Node 18/20 Tidak Menemukan Test

**Tanggal:** 2026-06-11

### Gejala

GitHub Actions matrix menghasilkan:

- Ubuntu Node 18/20/22: lulus.
- macOS Node 18/20/22: lulus.
- Windows Node 22: lulus.
- Windows Node 18/20: gagal.

Error pada step `Test CLI`:

```text
Could not find 'D:\a\devmap\devmap\packages\cli\test\*.test.ts'
```

Script yang digunakan:

```json
{
  "test:unit": "tsx --test test/*.test.ts"
}
```

### Akar Masalah

Wildcard `test/*.test.ts` tidak di-expand secara konsisten oleh shell Windows.
Pada Node.js 18 dan 20, path tersebut diteruskan sebagai teks literal kepada test
runner.

Node.js 22 dapat menangani pola tersebut, sehingga masalah hanya terlihat pada
Windows Node 18 dan 20.

### Solusi

Buat runner cross-platform:

```text
packages/cli/test/run-tests.ts
```

Runner membaca isi folder test menggunakan `readdir()`, memilih file dengan
suffix `.test.ts`, mengurutkannya, lalu meng-import setiap file.

Script diubah menjadi:

```json
{
  "test:unit": "tsx test/run-tests.ts"
}
```

### Verifikasi

Runner diuji langsung pada Windows menggunakan Node.js 18 dan 20:

```powershell
npx -p node@18 node packages\cli\node_modules\tsx\dist\cli.mjs packages\cli\test\run-tests.ts
npx -p node@20 node packages\cli\node_modules\tsx\dist\cli.mjs packages\cli\test\run-tests.ts
```

Hasil keduanya:

```text
tests 20
pass 20
fail 0
```

Commit perbaikan:

```text
745f1ed Fix test discovery on Windows
```

### Pelajaran

Jangan mengandalkan shell glob untuk script npm yang harus berjalan lintas OS.
Gunakan Node.js untuk menemukan file secara eksplisit.

---

## 4. Analyzer Salah Mendeteksi Framework dari Test Fixture

**Tanggal:** 2026-06-10

### Gejala

Ketika DevMap menganalisis repository DevMap sendiri, hasilnya salah:

```text
Framework: express
Routes: /payments
External Services: NextAuth, Prisma, Stripe
```

Padahal Express, route payment, NextAuth, Prisma, dan Stripe tersebut hanya ada
di dalam fixture automated test.

### Akar Masalah

Framework detector, route detector, service detector, database detector, feature
detector, dan entry point detector membaca seluruh file hasil scanner tanpa
membedakan source production dan fixture/test.

### Solusi

- Tambahkan `sourceScope.ts`.
- Buat fungsi `isArchitectureSource()`.
- Keluarkan path berikut dari bukti arsitektur:
  - `test/`
  - `tests/`
  - `fixtures/`
  - `__tests__/`
  - `__fixtures__/`
  - file `*.test.*`
  - file `*.spec.*`
  - dokumentasi
- Terapkan scope tersebut pada seluruh detector yang menghasilkan kesimpulan
  arsitektur.

File test tetap dapat masuk scanner dan dependency graph bila dibutuhkan, tetapi
tidak digunakan untuk menyimpulkan framework atau feature production.

### Verifikasi

Setelah diperbaiki, analisis repository DevMap menghasilkan:

```text
Framework: unknown
Routes: None detected
External Services: None detected
```

Entry point fixture juga tidak lagi muncul pada hasil utama.

### Pelajaran

Scanner dan architectural evidence adalah dua konsep berbeda. Sebuah file boleh
dipindai, tetapi belum tentu boleh dipakai untuk menyimpulkan arsitektur
production.

---

## 5. Snapshot Lama Tidak Memiliki Kontrak yang Aman

**Tanggal:** 2026-06-10

### Gejala

Snapshot awal belum memiliki:

- schema version;
- project fingerprint;
- validasi required fields;
- perbedaan antara snapshot missing, corrupt, dan unsupported.

`readSnapshot()` langsung melakukan `JSON.parse()` lalu type cast.

### Akar Masalah

Snapshot diperlakukan sebagai object TypeScript terpercaya, padahal file JSON
dapat rusak, diedit manual, atau berasal dari DevMap versi lain.

### Solusi

- Tambahkan `version: "1"`.
- Tambahkan project `fingerprint`.
- Tambahkan `inspectSnapshot()` dengan status:
  - `missing`
  - `valid`
  - `corrupt`
  - `unsupported`
- Tambahkan error actionable untuk corrupt dan unsupported schema.
- Tambahkan stale detection dengan membandingkan fingerprint source saat ini.
- Reuse snapshot ketika fingerprint project tidak berubah.

### Verifikasi

Automated test memeriksa:

- snapshot dapat disimpan dan dibaca kembali;
- fingerprint stabil jika source tidak berubah;
- fingerprint berubah setelah source berubah;
- corrupt JSON terdeteksi;
- unsupported schema terdeteksi;
- project unchanged menggunakan snapshot lama.

### Pelajaran

Snapshot adalah kontrak publik antarbagian DevMap. File tersebut harus
divalidasi seperti input eksternal, bukan hanya di-cast ke interface.

---

## 6. Peringatan Snapshot Stale Muncul Saat Verifikasi Paralel

**Tanggal:** 2026-06-10

### Gejala

Saat `analyze` dan `ask` dijalankan bersamaan dalam proses verifikasi, `ask`
menampilkan:

```text
The project has changed since this snapshot was generated.
```

### Akar Masalah

`analyze` sedang menulis snapshot baru ketika `ask` membaca snapshot dan
menghitung fingerprint. Kedua command tersebut dijalankan paralel oleh proses
verifikasi, bukan oleh alur pengguna normal.

### Solusi

- Jalankan manual verification `analyze` lalu `ask` secara berurutan.
- Jangan memakai hasil race tersebut sebagai bukti bug stale detection.

### Verifikasi

Urutan berikut tidak menampilkan warning stale:

```powershell
node packages\cli\dist\index.js analyze
node packages\cli\dist\index.js ask "where is snapshot validation handled"
```

### Pelajaran

Test yang aman diparalelkan belum tentu aman untuk command yang membaca dan
menulis artifact project yang sama.

---

## 7. Tarball npm Memasukkan File yang Tidak Seharusnya

**Tanggal ditemukan:** 2026-06-10

**Status:** Selesai.

### Gejala

Dry-run package:

```powershell
pnpm --filter devmap pack --dry-run
```

menunjukkan tarball ikut membawa:

- `.devmap/snapshot.json`
- folder `src/`
- folder `test/`
- test fixture
- fixture `.env`
- fixture `node_modules`

### Akar Masalah

Package CLI belum memiliki allowlist `files` atau `.npmignore` yang ketat.

### Solusi

Gunakan allowlist pada `packages/cli/package.json`, misalnya:

```json
{
  "files": [
    "dist",
    "README.md",
    "LICENSE"
  ]
}
```

Tambahkan script `prepack` untuk memastikan build selalu dibuat sebelum tarball.

Pastikan fixture `.env`, test, source development, dan snapshot lokal tidak
masuk package.

### Verifikasi

```powershell
pnpm --filter devmap pack --pack-destination artifacts
npm exec --yes --package .\artifacts\devmap-0.1.0.tgz -- devmap --version
npm exec --yes --package .\artifacts\devmap-0.1.0.tgz -- devmap --help
```

Tarball hanya berisi `dist`, `package.json`, `README.md`, dan `LICENSE`.
Command versi dan help berhasil langsung dari tarball.

### Pelajaran

`.gitignore` tidak cukup untuk mengontrol isi package npm. Selalu periksa hasil
`pack --dry-run` sebelum publish.

---

## 8. Context Builder Harus Membatasi Akses File

**Tanggal:** 2026-06-11

### Risiko

Context Builder membaca path yang berasal dari snapshot. Snapshot dapat diedit
manual dan berisi path seperti:

```text
../outside-secret.ts
```

Tanpa validasi, DevMap berisiko membaca file di luar project root dan
mengirimkannya ke AI.

### Solusi

- Resolve project root menggunakan `realpath()`.
- Resolve candidate file.
- Hitung `relative(root, candidate)`.
- Tolak absolute path dan path yang dimulai dengan `..`.
- Resolve real path candidate untuk mencegah escape melalui symlink.
- Ulangi boundary check setelah symlink di-resolve.

### Verifikasi

Automated test menambahkan path berbahaya ke `snapshot.fileIndex`, kemudian
memastikan:

- file tersebut tidak dipilih;
- isi file di luar root tidak terbaca;
- batas maksimal file tetap diterapkan.

### Pelajaran

Snapshot harus dianggap sebagai input yang tidak sepenuhnya terpercaya.
Keamanan path wajib diperiksa sebelum membaca source file.

---

## 9. Default Model Groq di PRD Sudah Tidak Tersedia

**Tanggal:** 2026-06-11

### Gejala

PRD menetapkan model berikut sebagai default:

```text
qwen-2.5-coder-32b
```

Model tersebut tidak lagi tercantum pada daftar model aktif Groq.

### Akar Masalah

Ketersediaan model AI provider berubah dari waktu ke waktu. Model routing di PRD
dibuat berdasarkan katalog lama dan belum diverifikasi ulang sebelum integrasi
completion client.

Groq saat ini menyediakan:

- `openai/gpt-oss-20b` sebagai production model;
- `llama-3.3-70b-versatile` sebagai production model;
- `qwen/qwen3-32b` sebagai preview model.

Preview model tidak aman dijadikan default public release karena dapat dihentikan
dengan pemberitahuan singkat.

### Solusi

- Gunakan `openai/gpt-oss-20b` untuk standard `analyze`.
- Gunakan `llama-3.3-70b-versatile` untuk `analyze --deep`.
- Gunakan `llama-3.3-70b-versatile` sebagai fallback.
- Perbarui PRD dan architecture docs.
- Tambahkan model fallback pada Groq client.
- Hormati custom model dari config jika user tidak memakai nilai `auto`.

### Verifikasi

- Model diverifikasi melalui dokumentasi resmi Groq pada 2026-06-11.
- Automated test memastikan fallback dipakai ketika primary model menerima
  response model unavailable.
- Automated test memastikan config `auto` memakai default model terbaru.

### Pelajaran

Model ID provider bukan konstanta permanen. Verifikasi production model list
sebelum release dan jangan menjadikan preview model sebagai default.

---

## 10. Smoke Test npx Paralel Membaca Instalasi yang Belum Selesai

**Tanggal:** 2026-06-11

**Status:** Selesai.

### Gejala

`devmap --version` berhasil, tetapi `devmap --help` sempat gagal dengan:

```text
ENOENT: no such file or directory, open '...\node_modules\devmap\dist\commands\init.js'
```

### Akar Masalah

Dua command `npx` dijalankan paralel dan memakai cache `_npx` yang sama.
Salah satu proses mulai menjalankan binary ketika proses lain masih menyiapkan
isi package. Tarball dan instalasi akhirnya sama-sama memiliki `init.js`.

### Solusi

- Jalankan smoke test package secara berurutan.
- Gunakan cache npm terpisah untuk setiap instalasi ketika perlu isolasi penuh.
- Jangan menyimpulkan file tarball hilang sebelum memeriksa isi arsip dengan
  `tar -tf`.

### Verifikasi

```powershell
npm exec --yes --cache "$env:TEMP\devmap-version" --package $tarball -- devmap --version
npm exec --yes --cache "$env:TEMP\devmap-help" --package $tarball -- devmap --help
```

Keduanya berhasil.

### Pelajaran

Package installation bukan operasi yang aman diparalelkan ketika proses berbagi
cache yang sama. Smoke test distribusi harus deterministik dan berurutan.

---

## 11. Pertanyaan NextAuth Jatuh ke Fallback Critical File

**Tanggal:** 2026-06-11

**Status:** Selesai.

### Gejala

Pada benchmark Context Builder, pertanyaan:

```text
Explain the NextAuth configuration
```

menempatkan `app/api/session/route.ts` di posisi pertama, bukan `lib/auth.ts`.
File yang benar masih masuk top-3, tetapi top-1 accuracy hanya 19/20.

### Akar Masalah

Keyword tokenizer menghasilkan `nextauth`, sedangkan concept alias auth hanya
memiliki `auth` dan tidak memiliki bentuk nama provider tersebut. Karena tidak
ada direct match, ranking jatuh ke fallback critical file.

### Solusi

Tambahkan `nextauth` ke concept alias authentication.

### Verifikasi

```powershell
pnpm --filter devmap exec tsx --test test/context-builder-eval.test.ts
```

Hasil:

```text
Context Builder top-1 accuracy: 20/20
Context Builder top-3 recall: 20/20
```

### Pelajaran

Concept alias perlu mencakup nama provider populer, bukan hanya nama concern
generik. Eval bilingual membantu menemukan gap yang tidak terlihat dari unit
test satu pertanyaan.

---

## 12. Jawaban AI Menampilkan Markdown Mentah di Terminal

**Tanggal:** 2026-06-12

**Status:** Selesai.

### Gejala

Output `devmap ask` (sebelum dihapus) menampilkan marker seperti `**bold**`, backtick, dan table
pipe secara literal. Tabel lebar terpotong oleh terminal dan sulit dipindai.

### Akar Masalah

Konten AI langsung dikirim ke `output.codeBlock()`. Helper tersebut cocok untuk
source preview, tetapi tidak memahami struktur Markdown yang dihasilkan model.

### Solusi

- Tambahkan pure utility `renderTerminalMarkdown()`.
- Render heading, prose, list, fenced code, dan inline formatting.
- Ubah Markdown table menjadi record vertikal.
- Bungkus text berdasarkan lebar terminal.
- Gunakan renderer hanya untuk jawaban AI `analyze`.
- Pertahankan `codeBlock()` untuk static source context.

### Verifikasi

- Unit test mencakup heading, inline marker, list, table, wrapping, dan code
  fence.
- Integration test memastikan output `analyze` tidak
  menampilkan marker Markdown mentah.
- Preview manual dengan contoh database menghasilkan blok `users` dan `rooms`
  yang terbaca tanpa table pipe.

### Pelajaran

AI response dan source preview adalah dua jenis output berbeda. AI response
memerlukan semantic rendering, sedangkan source code harus dipertahankan
literal.

---

## Checklist Saat Menambahkan Debug Baru

Tambahkan catatan baru ketika:

- error membutuhkan investigasi lebih dari sekadar typo;
- masalah hanya muncul pada OS atau versi Node tertentu;
- penyebab berbeda dari gejala awal;
- solusi mengubah arsitektur, konfigurasi, atau workflow;
- masalah berpotensi muncul kembali saat release.

Gunakan format:

```md
## Judul Masalah

**Tanggal:** YYYY-MM-DD
**Status:** Selesai / Belum selesai

### Gejala
### Akar Masalah
### Solusi
### Verifikasi
### Pelajaran
```
## 12. Packed E2E Mengasumsikan Layout Internal npm

**Tanggal:** 2026-06-13
**Status:** Selesai

### Gejala

Package smoke test gagal pada GitHub Actions Ubuntu dengan `MODULE_NOT_FOUND`
untuk path `node_modules/npm/bin/npm-cli.js`.

### Akar Masalah

Harness menyusun path internal npm relatif terhadap `process.execPath`.
Layout tersebut tersedia pada instalasi Node lokal tertentu, tetapi bukan
kontrak lintas platform dan tidak dipakai oleh image Node GitHub Actions.

### Solusi

Jalankan executable npm resmi yang berada di samping binary Node:

- `npm.cmd` pada Windows;
- `npm` pada Linux dan macOS.

Windows menjalankan `npm.cmd` melalui shell, sedangkan Node, pnpm, dan binary
Linux/macOS tetap dijalankan langsung. pnpm tetap memakai `npm_execpath` yang
disediakan oleh pnpm.

### Verifikasi

- `pnpm test:package-e2e`
- package smoke test GitHub Actions

### Pelajaran

Jangan bergantung pada struktur internal instalasi package manager. Gunakan
executable publiknya ketika menguji perilaku CLI lintas platform.

## 13. Persisted Data Dipercaya Tanpa Validasi Mendalam

**Tanggal:** 2026-06-14
**Status:** Selesai

### Gejala

Config dengan schema salah tetap dianggap valid, dan snapshot dengan entry
`fileIndex` tidak lengkap dapat membuat Context Builder melempar `TypeError`.
Groq client juga berhenti setelah satu retry ketika beberapa respons 429 muncul
berturut-turut.

### Akar Masalah

Validasi hanya dilakukan pada JSON dan field snapshot tingkat atas. Data lokal
yang dapat rusak atau berasal dari versi lama langsung di-cast ke type
TypeScript. Retry rate limit memakai satu cabang `if`, bukan loop berbatas.

### Solusi

- Validasi provider dan model config sebelum mengembalikan config.
- Validasi shape setiap entry `fileIndex` sebelum snapshot dianggap valid.
- Retry HTTP 429 maksimal tiga kali dengan backoff 1x, 2x, dan 4x.

### Verifikasi

- Automated tests untuk config invalid dan entry `fileIndex` invalid.
- Automated tests untuk recovery setelah tiga 429 dan error setelah retry habis.
- `pnpm test:cli`
- `pnpm test:package-e2e`

### Pelajaran

TypeScript type assertion tidak memvalidasi data runtime. Semua data persisted
harus melewati boundary validation sebelum dipakai oleh command lain.

## 14. Ask Output Terlalu Ramai Dan Jawaban Berulang (removed)

**Tanggal:** 2026-06-16
**Status:** Selesai

### Gejala

Output `devmap ask` (sebelum dihapus) menampilkan `Relevant Files` dengan alasan scoring yang panjang
dan jawaban AI dapat mengulang kalimat, memberi high-level outline terlalu
panjang, atau menampilkan contoh kode padahal user hanya butuh arah file.

### Akar Masalah

Output human-readable memakai detail ranking internal yang lebih cocok untuk
machine/debug output. Keyword extraction juga masih menyimpan connector word
English seperti `to` dan `in`, sehingga partial match dapat menaikkan file yang
tidak relevan. Prompt `ask` belum memberi kontrak format yang cukup tegas.

### Solusi

- Human output `Relevant Files` hanya menampilkan path.
- Alasan scoring tetap dipertahankan pada `ask --json`.
- Connector word English umum dikeluarkan dari keyword ranking.
- Action word English dipisahkan menjadi intent generik, bukan hardcoded ke
  satu topik atau satu file.
- Path/export scoring lebih memprioritaskan exact search terms daripada
  substring match.
- Retrieval menambahkan confidence dan minimum relevance threshold. Jika tidak
  ada file yang melewati threshold, `ask` berhenti dengan jawaban lokal
  low-confidence tanpa memanggil Groq.
- Context file menyiapkan field `exports`, `topFunctions`, dan `purpose` untuk
  function-level navigation berikutnya tanpa mengubah scope extraction sekarang.
- Prompt `ask` meminta direct answer, `Key Files`, `Evidence` jika perlu,
  `Limits` jika context kurang, dan melarang repetisi serta code example panjang
  kecuali diminta. Untuk pertanyaan implementasi, prompt mengarahkan jawaban ke
  file/fungsi existing dalam context sebelum menyarankan file baru.

### Verifikasi

- `pnpm --filter devmap exec tsx --test test/context-builder.test.ts test/ai-client.test.ts`

### Pelajaran

Informasi ranking bagus untuk agent dan debugging, tetapi terlalu bising untuk
terminal manusia. Human mode harus ringkas; machine detail harus berada di JSON.
Untuk MVP, `ask` adalah navigation helper berbasis snapshot, bukan coding
agent. Low-confidence harus hemat token dan jujur, bukan meminta AI menebak.

## 15. Ask Retrieval Butuh Recall Tanpa Mengorbankan Precision

**Tanggal:** 2026-06-17
**Status:** Selesai

### Gejala

Keyword-only retrieval terlalu kaku untuk istilah developer yang berbeda-beda,
tetapi menambah alias hardcoded per teknologi berisiko membuat DevMap menjadi
kumpulan special-case React/Auth/OAuth.

### Akar Masalah

Context Builder perlu membedakan kata asli user, inferred retrieval hint, dan
confidence ranking. Tanpa pemisahan itu, expanded concept dapat mengalahkan
direct match atau membuat file lemah terlihat seolah relevan.

### Solusi

- Tambahkan query expansion Groq ringan yang hanya menghasilkan JSON array
  retrieval terms.
- Simpan `expandedTerms` di `QuestionContext`.
- Beri bobot expanded terms lebih rendah dari keyword langsung.
- Gunakan confidence 70/40 dan threshold 25 sebelum membaca context file.
- Jika confidence `low`, hentikan sebelum answer model dan tampilkan jawaban
  lokal yang transparan.
- Jika expansion gagal atau JSON invalid, fallback ke keyword-only behavior.

### Verifikasi

- Expanded terms ikut ranking.
- Direct keyword match mengalahkan expanded-term match.
- File di bawah threshold dikeluarkan.
- Invalid expansion JSON fallback aman.
- Focused suite:

```powershell
pnpm --filter devmap exec tsx --test test/context-builder.test.ts test/ai-client.test.ts
```

### Pelajaran

LLM boleh membantu recall, tetapi deterministic scorer tetap harus memegang
kendali ranking. Untuk MVP, Ask harus menjadi navigator yang jujur: kalau bukti
lemah, lebih baik mengaku tidak menemukan strong match daripada menyusun
jawaban yang terdengar yakin.

## 16. Snapshot Perlu Purpose Tanpa Membuat Analyze Lambat

**Tanggal:** 2026-06-17
**Status:** Selesai

### Gejala

Snapshot lama menyimpan path, imports, exports, dan line count, tetapi belum
menjelaskan file dipakai untuk apa. Akibatnya Ask dan calon onboarding/flow
harus menebak purpose dari nama file atau membaca source context lagi.

### Akar Masalah

`fileIndex` belum memiliki metadata navigasi seperti purpose, responsibility
scope, feature ownership, search terms, dan importance. Jika purpose dibuat
dengan AI per file, analyze akan lambat dan boros.

### Solusi

- Tambahkan metadata Tier 1 di `fileIndex`.
- Isi `scope`, `featureRefs`, `searchTerms`, dan `importance` secara statis.
- Beri fallback purpose deterministik untuk file penting.
- Tambahkan AI enrichment batched maksimal 20 file per call untuk memperbaiki
  purpose/searchTerms saat API key tersedia.
- Jika AI enrichment gagal, analyze tetap menyimpan snapshot valid.
- Tambahkan `flows` minimal hanya untuk high-confidence features.

### Verifikasi

- `test/analyzers.test.ts` mengecek field snapshot Tier 1.
- `test/analyze-ai.test.ts` mengecek batch AI dan failure fallback.
- `test/context-builder.test.ts` mengecek searchTerms/feature metadata ikut
  retrieval.

### Pelajaran

Snapshot kuat bukan berarti menyimpan source lebih banyak. Yang paling berguna
adalah metadata kecil yang menjelaskan tujuan file dan hubungan antar bagian,
supaya AI agent dapat bergerak lebih cepat tanpa eksplorasi ulang.

## 17. Astro Latest Tidak Kompatibel Dengan Target Node 18

**Tanggal:** 2026-06-18
**Status:** Selesai

### Gejala

Saat migrasi landing page dari Vue ke Astro, `pnpm install` dengan dependency
`astro@latest` mengambil `astro@6.4.8`. Lockfile menunjukkan engine:

```text
node >=22.12.0
```

Ini bertentangan dengan requirement DevMap yang masih mendukung Node.js 18+.

### Akar Masalah

Specifier `latest` mengikuti rilis Astro terbaru, bukan versi mayor yang cocok
dengan target runtime repository. Framework frontend dapat menaikkan requirement
Node pada major release baru.

### Solusi

- Pin Astro ke `5.7.14`.
- Verifikasi lockfile menunjukkan engine:

```text
node ^18.17.1 || ^20.3.0 || >=22.0.0
```

- Pertahankan `@astrojs/check` untuk menjalankan `astro check` sebelum build.

### Verifikasi

```powershell
pnpm install
pnpm build:web
```

`astro check` menghasilkan 0 diagnostics dan `astro build` berhasil membuat
static route `/index.html`.

### Pelajaran

Jangan memakai `latest` untuk dependency framework pada repo yang memiliki
target Node eksplisit. Cek engine package yang ter-resolve di lockfile sebelum
menganggap build lokal cukup aman untuk CI.

## 18. Agent Skills Terdeteksi Sebagai Fitur AI Project

**Tanggal:** 2026-06-18
**Status:** Selesai

### Gejala

Snapshot DevMap mendeteksi `.agents/skills` sebagai bagian project dan
menganggap skill development agent sebagai sistem AI terintegrasi. Padahal
folder tersebut hanya dipakai untuk instruksi agent saat mengembangkan DevMap.

### Akar Masalah

Scanner belum mengabaikan folder metadata agent development. Akibatnya file
seperti `.agents/skills/*/SKILL.md` ikut terbaca oleh analyzer fitur dan service.

### Solusi

- Tambahkan `.agent` dan `.agents` ke ignore directory scanner.
- Tambahkan test scanner untuk memastikan `.agents/skills` tidak masuk hasil
  scan.

### Verifikasi

```powershell
pnpm --filter devmap exec tsx --test test/analyzers.test.ts
```

### Pelajaran

Folder dotfile yang dipakai alat development dapat berisi kata kunci AI, auth,
atau service. Scanner harus membedakan metadata development dari source project
agar snapshot tetap merepresentasikan aplikasi yang dianalisis.

## 19. Authentication Palsu Dari Prompt Dan Dokumentasi Source

**Tanggal:** 2026-06-20
**Status:** Selesai

### Gejala

Setelah role filtering pertama, snapshot DevMap sendiri masih mendeteksi
Authentication dari `contextBuilder.ts`, `snapshotEnrichment.ts`, onboarding,
dan generated instructions. File tersebut hanya menyebut contoh auth di string.

### Akar Masalah

Fallback semantic auth role membaca seluruh content dan menganggap kombinasi
kata `auth`, `session`, `middleware`, atau `guard` sebagai runtime behavior.
Prompt dan dokumentasi embedded memenuhi pola itu tanpa implementasi auth.

### Solusi

- Technical features tidak memakai documentation, landing UI, atau test files.
- Auth consumer membutuhkan bukti path, import, atau symbol.
- Guard membutuhkan bukti auth dan guard pada path/symbol/import, bukan content
  bebas.
- Provider membutuhkan auth import atau symbol yang kuat.
- Regression fixture memasukkan prompt-like strings agar bug tidak kembali.

### Verifikasi

Focused analyzer tests lulus dan fresh analysis pada root DevMap menghasilkan
AI Integration, Analysis Engine, CLI Commands, Documentation, Snapshot Engine,
serta Web Landing tanpa Authentication.

### Pelajaran

Kata teknis di prompt, docs, dan detector source bukan bukti capability runtime.
Feature attribution harus bertumpu pada struktur kode dan ownership file.


## 20. File Non-Native (.vue .svelte .astro) Tidak Ter-analyze Dengan Benar

**Tanggal:** 2026-06-26
**Status:** Selesai

### Gejala

File `.vue`, `.svelte`, dan `.astro` masuk `HeuristicAnalyzer` yang hanya
pakai regex. Akibatnya import dan symbol dari `<script>` block tidak
terdeteksi dengan akurat. Confidence selalu `"medium"` padahal file ini
adalah source code penuh yang bisa di-parse AST.

### Akar Masalah

ts-morph adalah pure TypeScript/JavaScript parser â€” dia tidak mengerti
format SFC (Single File Component) yang mencampur template, style, dan
script dalam satu file. Tidak ada preprocessing step yang memisahkan
script block sebelum dilempar ke ts-morph.

### Solusi

Buat layer `preprocessors/` sebelum ts-morph:

```
ScannedFile (.vue/.svelte/.astro)
  â†’ preprocessor.extract()     ekstrak pure JS/TS dari script block
  â†’ ExtractedScript             pure code + language + lineOffset
  â†’ ts-morph parse              semantic analysis seperti .ts biasa
  â†’ FileAnalysis (confidence: "high")
```

Setiap format punya preprocessor sendiri:
- `VuePreprocessor` â€” regex match `<script>` dengan optional `lang="ts"`
- `SveltePreprocessor` â€” prefer instance script, fallback ke module script
- `AstroPreprocessor` â€” match frontmatter antara `---` fences

File tanpa script block (template-only component) return `null` dari
`extract()` â€” `TsMorphAnalyzer` handle ini dengan empty medium-confidence
analysis daripada crash.

`HeuristicAnalyzer.supports()` dihapus dari ketiga extension ini agar
boundary antar analyzer eksplisit. Sebelumnya ada overlap yang membuat
fallback implicit dan sulit di-debug.

### Verifikasi

Analyze project Vue/Nuxt atau Astro â€” file `.vue` dan `.astro` sekarang
punya `analyzer: "ts-morph"` dan `analysisConfidence: "high"` di
`fileIndex`.

### Pelajaran

File yang punya embedded JS/TS butuh preprocessing sebelum masuk AST
parser. Interface `LanguagePreprocessor` memisahkan extraction concern dari
parsing concern â€” tambah format baru tidak perlu ubah ts-morph logic.

---

## 21. Feature Detection Hardcode ke Domain DevMap Sendiri

**Tanggal:** 2026-06-26
**Status:** Selesai

### Gejala

Hasil `devmap analyze` pada project lain (DevNote, toko online, dll) hanya
menampilkan:

```
Authentication âœ…
Database âœ…
Documentation âœ…
Sisanya noise atau kosong âŒ
```

Feature seperti "Snippet Management", "Workspace", "Order Management" tidak
muncul. Sementara di project DevMap sendiri ada "Snapshot Engine" dan
"Analysis Engine" yang tidak relevan untuk project lain.

### Akar Masalah

`featureDetector.ts` punya dua masalah utama:

1. `ROLE_FEATURES` mengandung `"snapshot-engine"` dan `"analysis-engine"`
   yang hanya match di folder `/src/analyzers/` dan `/src/cache/` â€” path
   spesifik DevMap. Project lain selalu evidence kosong.

2. `FEATURE_FILE_PRIORITIES` berisi regex path DevMap seperti:
   `/\/analyzers\/tsmorphanalyzer\.[cm]?[jt]s$/` â€” sorting jadi arbitrary
   untuk project lain karena semua pattern miss.

3. Tidak ada mekanisme untuk detect domain features seperti "Snippet
   Management" atau "Workspace" yang bergantung pada apa yang project
   *lakukan*, bukan library apa yang dipakai.

### Solusi

Redesign feature detection menjadi pipeline berlayer:

```
Layer 1 â€” Technical Features (library-based, tetap ada)
  FEATURE_SIGNALS: diperluas dari 6 ke 15 signals
  matchesSignal: whole-word fix untuk term pendek

Layer 2 â€” Entity Extraction (schema-based)
  PrismaExtractor: parse schema.prisma â†’ entity names + relations
  RouteFallbackExtractor: derive entity hints dari URL segments

Layer 3 â€” Capability Detection (route-based)
  CRUD: group routes by resource + HTTP methods
  Behavioral: sharing, collaboration, discovery, social, dll

Layer 4 â€” Feature Assembly (consume Layer 1-3)
  capabilitiesToFeatures(): CRUD capability â†’ "Snippet Management"
  entityGraphToFeatures(): Prisma entity â†’ feature dengan relation context

Layer 5 â€” AI Domain Inference (optional, structured metadata)
  Input: entities + capabilities + technical features (bukan raw code)
  Output: domain name + domain-specific features
  Token: ~300-500 per call
```

Keputusan utama: **tidak** implement route-segment-to-feature-name mapping
(`/snippets` â†’ "Snippet Management") karena approach ini sama hardcode-nya
dengan yang sebelumnya â€” cuma pindah layer. Entity extraction + capability
detection lebih scalable karena tidak perlu tau nama domain upfront.

`fileRole.ts` di-generalize: hapus `"snapshot-engine"` dan
`"analysis-engine"`, tambah 6 generic architectural roles.

### Verifikasi

Analyze DevNote menghasilkan:
```
Snippet Management    âœ… dari CRUD capability /api/snippets
Content Sharing       âœ… dari behavioral signal /snippets/[id]/share
Team Collaboration    âœ… dari /workspaces/[id]/members + /join
Social Interactions   âœ… dari /snippets/[id]/like + /favorite
API Layer             âœ… dari fileRole "api-handler"
Service Layer         âœ… dari fileRole "service"
AI Integration        âŒ false positive dihilangkan (lihat #22)
```

### Pelajaran

Feature detector yang bagus harus bisa jawab: "apa yang project ini
*lakukan*?" bukan hanya "library apa yang dipakai?". Entity dan route
adalah dua sumber informasi yang paling reliable karena keduanya adalah
kontrak eksplisit project â€” bukan inferred dari naming.

Domain-specific features (Syntax Highlighting, Certificate Generation, dll)
memang tidak bisa di-detect secara static karena terlalu domain-specific.
Itu territory AI inference â€” dan AI inference harus terima structured
metadata, bukan raw source code.

---

## 22. "ai" Substring Match False Positive di Feature Detection

**Tanggal:** 2026-06-26
**Status:** Selesai

### Gejala

DevNote ke-detect punya "AI Integration" dengan evidence:
- `apps/web/src/components/snippet/shared/SnippetDetail.tsx`
- `apps/web/tailwind.config.ts`
- `apps/web/src/components/snippet/SnippetList.tsx`

DevNote tidak memakai AI library apapun.

### Akar Masalah

`matchesSignal()` pakai `path.includes(term)` untuk semua terms termasuk
term pendek `"ai"`. Substring match menemukan:

```
"tailwind"    â†’ "t-AI-lwind"  â†’ match!
"detail"      â†’ "det-AI-l"   â†’ match!
"SnippetList" â†’ tidak match   â†’ tapi file lain match
```

Karena confidence dihitung dari jumlah evidence, banyak false positive
membuat confidence "high".

### Solusi

Term â‰¤3 karakter harus match sebagai whole word, bukan substring:

```typescript
function matchesPathTerm(path: string, term: string): boolean {
  if (term.length <= 3) {
    return new RegExp(`(?:^|[/._-])${escapeRegex(term)}(?:[/._-]|$)`).test(path)
  }
  return path.includes(term)
}
```

Test:
```
"tailwind.config.ts" + "ai" â†’ âŒ (ai di tengah kata, tidak ada separator)
"src/ai/provider.ts" + "ai" â†’ âœ… (ai sebagai path segment, dikelilingi /)
"lib/ai.ts" + "ai"          â†’ âœ… (ai diikuti .)
"SnippetDetail.tsx" + "ai"  â†’ âŒ (ai di tengah kata)
```

Terms yang kena fix: `"ai"`, `"cms"`, `"db"`, `"i18n"`, `"l10n"`.
Long terms seperti `"stripe"`, `"openai"`, `"redis"` tetap substring match.

### Verifikasi

Analyze DevNote â€” "AI Integration" tidak muncul lagi di features.

### Pelajaran

Term pendek dalam feature detection selalu berisiko substring false positive.
Semua term â‰¤3 karakter harus pakai whole-word matching di path check.
Import matching tetap aman pakai substring karena import specifiers adalah
package names yang well-defined.

---

## 23. routeDetector Miss Monorepo Prefix

**Tanggal:** 2026-06-26
**Status:** Selesai

### Gejala

`devmap analyze` pada DevNote (monorepo dengan path `apps/web/src/app/...`)
menghasilkan:

```
Routes
â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
None detected yet
```

Padahal Entry Points sudah ke-detect dengan benar, termasuk:
```
apps/web/src/app/api/auth/[...nextauth]/route.ts
```

### Akar Masalah

Regex di `detectNextRoutes()` memakai `^` anchor:

```typescript
/^(?:src\/)?app\/(.+\/)?(page|route)\.[jt]sx?$/
```

Anchor `^` memaksa match dari awal string. Path `apps/web/src/app/...`
punya prefix `apps/web/` yang membuat anchor miss.

### Solusi

Ganti `^` dengan `(?:^|\/)` agar match di manapun dalam path:

```typescript
/(?:^|\/)(?:src\/)?app\/(.+\/)?(page|route)\.[jt]sx?$/
```

Fix yang sama diterapkan ke Pages Router pattern. `(?:^|\/)` artinya:
"match di awal string ATAU setelah slash" â€” works untuk single-package
dan monorepo.

### Verifikasi

Analyze DevNote menghasilkan 35 routes terdeteksi dengan benar:
```
/api/snippets â†’ apps/web/src/app/api/snippets/route.ts
/workspaces/[id] â†’ apps/web/src/app/(dashboard)/workspaces/[id]/page.tsx
...
```

### Pelajaran

Regex dengan `^` anchor assume path dimulai dari project root. Monorepo
dengan workspace packages (`apps/web/`, `packages/cli/`) melanggar asumsi
ini. Gunakan `(?:^|\/)` untuk pattern yang harus berlaku di semua level path.

---

## 24. Test `flow --json` Tidak Sengaja Memanggil AI Live

**Tanggal:** 2026-08-05
**Status:** Selesai

### Gejala

Test `flow-command.test.ts` yang seharusnya "tanpa AI" gagal di dua tempat:
note "AI flow narration is not configured" tidak muncul, dan `--json`
mengembalikan `narrated: true` padahal test mengharapkan `false`.

### Akar Masalah

Mesin development memiliki config global nyata di `~/.devmap/config.json`
dengan API key valid. Test yang memanggil `flowCommand` tanpa dependency
`loadConfig` jatuh ke `readConfig` asli, sehingga flow membaca key tersebut
dan menjalankan narration AI live (memakai quota + membuat output tidak
deterministik).

### Solusi

Semua test tanpa AI wajib inject dependency:
`flowCommand(target, options, { loadConfig: async () => null })`. Test
narration tetap inject fake `createAiClient` seperti pola `analyze-ai.test.ts`.

### Verifikasi

`pnpm --filter devmap exec tsx --test test/flow-command.test.ts` â€” 10/10 pass,
tidak ada request AI live yang tersisa.

### Pelajaran

Test command yang membaca config global harus selalu inject `loadConfig`.
Config nyata di `~/.devmap/config.json` adalah lingkungan luar yang tidak
boleh mengubah hasil test. Hal yang sama berlaku untuk `map`/command lain
yang membaca config.

---

## 25. TypeScript Gagal Narrowing `HTMLElement | null` di Closure `renderOutput`

**Tanggal:** 2026-08-06
**Status:** Selesai

### Gejala

`CommandsSection.astro` (bagian palette GSAP) tidak bisa di-build: TypeScript
menolak pemanggilan metode di dalam closure `renderOutput` pada objek DOM yang
di-capture dari luar closure. Error intinya adalah null-narrowing yang hilang
di dalam fungsi callback.

### Akar Masalah

Astro menulis inline script dalam blok `<script>` dengan tipe yang di-infer
ketat. Saat sebuah elemen diambil lewat `querySelector` di scope luar lalu
dipakai di dalam closure async/callback, TS tidak lagi mempercayai hasil
narrowing `!` yang sudah dilakukan di scope luar, karena elemen bisa berubah
null di antara eksekusi. Menulis `output!.textContent = ...` di dalam closure
masih gagal karena narrowing tidak "stick" ke dalam fungsi.

### Solusi

Capture ke variabel lokal bertipe eksplisit tepat sebelum closure:

```ts
const outputEl = output as HTMLElement;
// di dalam renderOutput: outputEl.textContent = ...
```

Alias lokal bertipe `HTMLElement` (bukan `HTMLElement | null`) dianggap
konstan oleh TS, sehingga pemakaian di dalam closure aman tanpa assertion
berulang.

### Verifikasi

`pnpm --filter @devmap/web build` lulus 0 error; `#commands-data` JSON dan
chunk `ScrollTrigger`+lenis terlihat di `dist/index.html`.

### Pelajaran

Jangan re-narrowing elemen DOM di dalam closure pada script Astro strict;
buat alias lokal bertipe non-null sekali di scope luar. Hal yang sama berlaku
untuk element references yang dipakai dari `onClick`/observer callback.

---

## Checklist Saat Menambahkan Debug Baru

Tambahkan catatan baru ketika:

- error membutuhkan investigasi lebih dari sekadar typo;
- masalah hanya muncul pada OS atau versi Node tertentu;
- penyebab berbeda dari gejala awal;
- solusi mengubah arsitektur, konfigurasi, atau workflow;
- masalah berpotensi muncul kembali saat release.

Gunakan format:

```md
## Judul Masalah

**Tanggal:** YYYY-MM-DD
**Status:** Selesai / Belum selesai

### Gejala
### Akar Masalah
### Solusi
### Verifikasi
### Pelajaran
```

---

## 26. Publish npm Selalu Kena EOTP Meski Preferensi Akun auth-only

**Tanggal:** 2026-08-23
**Status:** Selesai

### Gejala

`pnpm publish --access public` untuk `@flaid/devmap@0.2.0` gagal dengan
`npm error code EOTP` ("This operation requires a one-time password from your
authenticator") padahal preferensi akun sudah `auth-only` (`npm profile get`
menunjukkan `two-factor auth: auth-only`). Halaman 2FA akun juga tidak
menawarkan pendaftaran authenticator app (TOTP) - hanya Security Key.

### Akar Masalah

Kebijakan npm era Agustus 2026 (banner "npm tokens that bypass 2FA are being
restricted"; docs `about-two-factor-authentication` editan 2026-08-03):

1. Publishing wajib disertai verifikasi 2FA - preferensi `auth-only` pada
   akun tidak lagi membebaskan operasi publish.
2. Alur enable 2FA di website npm kini hanya menyediakan **Security Key**
   (passkey/WebAuthn); enrollment authenticator app (TOTP) tidak ditawarkan,
   jadi tidak ada kode 6 digit untuk diketik.
3. Org yang baru dibuat menyertakan syarat 2FA member sehingga disable 2FA
   akun ikut diblokir ("you belong to 1 organization(s) that require it").

### Solusi

Buat **Granular Access Token dengan bypass 2FA**: scope `@flaid` permission
Read and write + opsi bypass two-factor authentication aktif. Token ditulis
sementara ke `%USERPROFILE%\.npmrc`
(`//registry.npmjs.org/:_authToken=...`), publish dijalankan, lalu `.npmrc`
dihapus dan token direvoke di website. Disable 2FA akun yang terblokir org
diselesaikan dengan mematikan sementara *2FA Enforcement* di halaman Members
org, lalu menyalakannya kembali setelah 2FA personal aktif.

### Verifikasi

- Output publish berakhir `+ @flaid/devmap@0.2.0`.
- `npm view @flaid/devmap version` mengembalikan `0.2.0` setelah propagasi
  CDN sekitar lima menit; halaman web package tampil lebih dulu daripada
  endpoint registry API, jadi 404 sementara bukan berarti publish gagal.
- Fresh install folder bersih: `npx -y @flaid/devmap@latest --version`
  mengembalikan `0.2.0`.

### Pelajaran

- Periksa docs platform terbaru sebelum mendebag alur otorisasi lama; UI dan
  kebijakan npm berubah signifikan pada 2026.
- Pola rilis sampai Januari 2027: granular bypass token sekali pakai per
  rilis. Setelah tanggal tersebut direct publishing via token bypass
  dibatasi - migrasi ke trusted publishing (OIDC).
- Token yang pernah melewati chat/session wajib langsung direvoke.

---

## 27. npm version Tidak Membuat Commit/Tag di Subpackage Monorepo pnpm

**Tanggal:** 2026-08-26

### Gejala


pm version minor -m "chore: release 0.3.0" dijalankan dari
packages/cli pada monorepo pnpm. Output hanya 0.3.0, exit code 0, dan
field ersion di packages/cli/package.json berubah - tetapi tidak ada
commit rilis, tidak ada tag baru (git tag -l masih hanya 0.2.0), dan
git push origin main --follow-tags hanya meng-push commit changelog.
Rilis hampir dianggap sudah ter-tag.

### Penyebab

Belum terdiagnosis pasti (perilaku npm@latest di workspace pnpm dengan
packageManager: pnpm@10.34.2). Yang jelas: 
pm version keluar sukses
tanpa melakukan operasi git apa pun, tanpa pesan error.

### Solusi

Lakukan langkah git secara eksplisit, jangan percaya 
pm version untuk
bagian git:

`powershell
npm version minor                       # cukup untuk ubah field version
git add packages/cli/package.json
git commit -m "chore: release x.y.z"
git tag -a vx.y.z -m "chore: release x.y.z"
git push origin main vx.y.z
`

Alternatif yang lebih aman: cek git status --porcelain + git tag -l
setelah 
pm version sebelum push; kalau tag baru tidak ada, jalankan
langkah manual.

### Verifikasi

- git ls-remote --tags origin menampilkan x.y.z.
- Tab Actions menjalankan workflow publish pada event tag tersebut.

### Pelajaran

- --follow-tags juga hanya meng-push tag **annotated** yang reachable;
  tag ringan atau tag yang gagal dibuat tidak akan ikut.
- Selalu verifikasi artefak git (commit + tag) sebelum menganggap rilis
  terpicu; output sukses dari tool bukan bukti.

---


## 28. Test Distribusi Mem-pin Versi Package sehingga Publish Workflow Gagal

**Tanggal:** 2026-08-26

### Gejala

Workflow publish.yml (trigger tag 0.3.0) gagal di langkah "Test CLI":
250 pass / 1 fail khusus di CI, padahal suite lokal Windows 251 pass semua.
Tes yang gagal: package-distribution.test.ts -
'0.3.0' !== '0.2.0'.

### Penyebab

Assertion ssert.equal(packageJson.version, "0.2.0") mem-pin versi secara
hardcoded. Verifikasi lokal pernah dijalankan **sebelum** bump versi, jadi
gagalnya baru muncul saat CI menjalankan ulang tes setelah versi dinaikkan.

### Solusi

Ganti assertion versi dengan pola semver:

`	s
assert.match(packageJson.version ?? "", /^\d+\.\d+\.\d+(?:-.+)?$/);
`

Karena npm belum menerbitkan apa pun saat kegagalan (publish adalah step
terakhir), tag aman digeser: fix di-commit ke main, lalu
git tag -f -a v0.3.0 ... + hapus/push ulang tag remote untuk memicu ulang
workflow.

### Verifikasi

- Suite lokal 251 pass dengan package.json versi 0.3.0.
- Run publish kedua sukses (conclusion: success) dan
  
pm view @flaid/devmap version ->  .3.0.

### Pelajaran

- Jangan pin nilai yang berubah tiap rilis (versi, tanggal) di dalam test;
  assert bentuk/polanya saja.
- Urutan gate penting: jalankan full test suite SETELAH bump versi sebelum
  menagih tag, karena bump bisa merusak asumsi test.
- Tag rilis yang belum ter-publish boleh digeser; setelah publish, tag
  bersifat permanen.

## 29. Test Onboarding Flaky di PowerShell karena stdin Masih TTY

**Tanggal:** 2026-10-03

### Gejala

`pnpm test:cli` lokal Windows: 272 pass / 1 fail.
`onboarding command renders a snapshot-based guide` fail — output markdown
berbahasa Indonesia (`Tentang project ini`) padahal assertion menunggu
`/What this is/`. Durasi test 321 detik (menggantung). Di sandbox Linux dan
CI, 273 pass semua.

### Akar Masalah

`resolveOnboardingLanguage()` (`packages/cli/src/commands/onboarding.ts`)
kembali `en` hanya bila `!prompt && !process.stdin.isTTY`; selebihnya membuat
prompt asli dan menunggu input. Di bawah pnpm di PowerShell, stdout sudah
di-pipe (spinner jatuh ke fallback `console.log`) tetapi stdin tetap TTY,
jadi test masuk jalur prompt interaktif dan menggantung. Dua test pertama
tidak mengoper `language` maupun prompt palsu, sehingga hasilnya tergantung
lingkungan — lolos di CI/sandbox secara kebetulan, bukan by design.

### Solusi

Buat kedua test hermetic dengan bahasa eksplisit:
`onboardingCommand({ projectRoot, language: "en" })`. Source tidak diubah —
prompt interaktif tanpa `--write` adalah intent dari commit `244373b`.
Test ketiga (bahasa `id` via prompt palsu) sudah hermetic dan tidak diubah.

### Verifikasi

- Targeted: `tsx --test test/onboarding-command.test.ts` → 3 pass / 0 fail
  dalam ~2 detik (sebelumnya 1 fail / 321 detik).
- Full: `pnpm test:cli` → 273 pass / 0 fail + `tsc --noEmit` bersih.

### Pelajaran

- Test yang memanggil kode ber-cabang TTY harus menginjeksi input
  (prompt palsu / flag eksplisit), jangan mengandalkan `stdin.isTTY`
  lingkungan runner.
- Durasi test yang melonjak (detik → menit) adalah sinyal test menunggu
  input interaktif, bukan test yang lambat.
---

## 30. Semua Hasil MCP Melaporkan `stale: true` pada Snapshot yang Baru Dibuat

**Tanggal:** 2026-10-29

### Gejala

Tes `devmap_overview` untuk server MCP gagal: `snapshot.stale` bernilai `true`
padahal snapshot baru saja dibuat dari fixture yang sama dan tidak ada file yang
diubah.

### Akar Masalah

Helper tes menganalisis fixture di tempatnya
(`createProjectMap(test/fixtures/nextjs-project)`) lalu menyimpan snapshot ke
direktori temp lain (`saveSnapshot(tempRoot, snapshot)`). Pemeriksaan stale
memindai file di `projectRoot` yang diberikan ke server (direktori temp, yang
hanya berisi `.devmap/`), sehingga fingerprint-nya tidak pernah sama dengan
fingerprint di snapshot. Kodenya benar; fixture-nya yang tidak mewakili project
yang nyata.

### Solusi

- Salin fixture ke direktori temp dengan `cp(..., { recursive: true })`, lalu
  jalankan `createProjectMap` dan `saveSnapshot` pada salinan itu.
- Tes baru yang butuh perubahan file (`addFile`) memakai project mini yang dibuat
  langsung di direktori temp.

### Verifikasi

- `node --import tsx --test test/mcp-server.test.ts` → 13 pass / 0 fail.
- Tes `results flag a stale snapshot after the project changes` membuktikan arah
  sebaliknya: `stale` berubah menjadi `true` hanya setelah file ditambahkan.

### Pelajaran

- Fingerprint snapshot terikat pada isi `projectRoot`. Tes yang membandingkan
  snapshot dengan project harus menganalisis dan menyimpan di direktori yang sama.
- Jika semua hasil tiba-tiba `stale: true`, periksa dulu apakah snapshot dan project
  yang dibandingkan memang folder yang sama sebelum mencurigai logika stale.

---

## 31. Rilis 0.9.0 Gagal karena Test `staleTtlMs: 0` Flaky di Runner yang Cepat

**Tanggal:** 2026-10-31

### Gejala

Workflow `publish.yml` untuk tag `v0.9.0` gagal di langkah `Test CLI`:
`# tests 482`, `# pass 481`, `# fail 1`. Paket belum terbit ke npm. Di laptop dan
di sandbox semua 482 test lulus. Log yang ditempel terpotong sehingga nama test
yang gagal tidak kelihatan, dan log lengkap tidak bisa diambil lewat API.

### Akar Masalah

`snapshotProvider` memakai ulang hasil cek stale selama
`now() - staleCache.at > ttl`. Dengan `staleTtlMs: 0`, dua panggilan di
milidetik yang sama tetap memakai cache karena `0 > 0` bernilai false. Test
`results flag a stale snapshot after the project changes` memanggil `get()`,
menambah file, lalu memanggil `get()` lagi; di mesin cepat kedua panggilan jatuh
di milidetik yang sama sehingga hasilnya `stale: false`.

Test ini tidak pernah jalan di runner sebelumnya karena workflow `ci.yml`
berstatus `disabled_manually`; hanya `publish.yml` (Linux saja) yang menjalankan
test, dan baru setelah test MCP ada.

### Solusi

- Ubah perbandingan menjadi `now() - staleCache.at >= ttl` (PR #138): TTL 0
  tidak pernah memakai cache. TTL default 10 detik tidak berubah.
- Tambah test dengan jam beku (`now: () => 1_000`) yang gagal tanpa perbaikan.
- Karena 0.9.0 belum terbit, versi tetap 0.9.0 dan tag `v0.9.0` dipindah ke
  merge commit #138 (hapus tag remote, buat ulang, push).

### Verifikasi

- Reproduksi: loop `mcp-*.test.ts` 8 kali di sandbox, test itu gagal 1 kali.
  Skrip dengan jam beku mereproduksi `stale: false` secara deterministik.
- Setelah perbaikan: `pnpm test:cli` 483 pass / 0 fail, loop 6 kali tanpa gagal.
- Publish ulang hijau, `npm view @flaid/devmap version` menampilkan `0.9.0`.

### Pelajaran

- TTL cache yang bernilai 0 harus berarti "jangan cache". Pakai `>=` (atau cek
  `ttl === 0`), jangan `>`.
- Test yang bergantung pada urutan waktu nyata gampang flaky di mesin cepat.
  Pakai jam yang bisa disuntik (`now`) dan uji kasus jam beku.
- Workflow yang dinonaktifkan membuat test baru tidak teruji di runner mana pun.
  Satu run publish yang gagal di langkah test aman: tidak ada yang terbit.
- Jika log CI terpotong, nama test yang gagal bisa dicari dengan mereproduksi
  lokal: fresh clone, `CI=true`, user non-root, `env -i`, lalu loop berulang.

---

## 32. Route Nest Kehilangan Prefix, Route Test Ikut Terhitung, Onboarding Library Salah

**Tanggal:** 2026-11-06

### Gejala

- cal.com: `@Controller({ path: "/v2/atoms/auth/oauth2/clients/:clientId" })` dengan `@Get("/")`
  dilaporkan sebagai route `/`.
- nest: 634 route, 633 di antaranya dari `*.spec.ts`, `e2e/`, `integration/` dan `sample/`.
  Entry point juga berisi `integration/*/app.module.ts`.
- fastify: `devmap onboarding` menulis "Personal app with caching as the core feature".

### Akar masalah

- `detectNestRoutes` hanya membaca argumen `@Controller` yang berupa string literal. Bentuk objek
  dan array menghasilkan prefix kosong.
- `detectRoutes` hanya memfilter file test di detector Next, Astro, Nuxt dan SvelteKit, bukan di
  detector lain. `isArchitectureSource` juga belum mengenal `integration/` dan `sample/`.
- `resolveOwnershipHint` menganggap project tanpa capability sharing, real-time atau social sebagai
  "Personal app", termasuk library yang tidak punya user sama sekali.

### Solusi

- Nest membaca `{ path }` dan array path (controller maupun method), lalu menghapus trailing slash.
- `detectRoutes` membuang route yang `file`-nya bukan `isArchitectureSource`. `integration` dan
  `sample` masuk ke `SAMPLE_SEGMENTS` (hanya dikenali di root atau root workspace member).
- `isLibraryOnly` di `modelBuilder.ts`: tagline dan `whatThisIs` memakai kata library.

### Verifikasi

- 3 test baru, `pnpm test` 541 pass / 0 fail.
- Jalankan ulang di clone nest, cal.com dan fastify: nest 1 route, cal.com route benar, fastify
  "a reusable library.".

### Pelajaran

- Fingerprint memuat versi DevMap, jadi snapshot lama dipakai ulang ("Project is unchanged")
  walau kode analyzer sudah berubah. Saat memverifikasi dari source, hapus `.devmap/` atau pakai
  `--fresh`.
- Filter file test sebaiknya satu titik di `detectRoutes`, bukan diulang di tiap detector.

---

## Peta operasi menyambungkan halaman ke endpoint yang tidak dipanggilnya

**Tanggal:** 2026-11-29

### Gejala

Di dub, halaman undangan (`/invites/[code]`) tercatat memakai `POST /api/links` dan belasan
endpoint lain. `GET /api` punya pemanggil padahal tidak ada yang memanggilnya.

### Akar masalah

- `screens` dihitung dari graph import per file. Satu import dari barrel (`@dub/ui`) menarik
  semua komponen di barrel itu.
- Library server (`lib/auth`, workflow) menyebut URL endpoint, lalu ikut terhubung ke setiap
  halaman yang mengimpornya.
- String `"/api/"` di `startsWith`/`replace`, key tipe OpenAPI dan alamat redirect OAuth dianggap
  panggilan.

### Solusi

- Import bernama diarahkan ke file yang mendeklarasikan namanya (`declaringImports`).
- Halaman hanya dihitung kalau panggilan ada di file halaman itu sendiri atau jalur import-nya
  melewati kode browser; jalur berhenti di modul `"use server"` / `server-only`.
- Perbandingan path, key tipe, contract generated di folder route, dan URL absolut di nilai
  level modul tidak membuka jalur ke halaman.

### Verifikasi

Test `screens follow calls the browser makes...` di `test/operations.test.ts`; jalankan ulang di
dub dan documenso lalu bandingkan `screens` dengan source.

### Pelajaran

- Graph import file cukup untuk impact analysis, terlalu kasar untuk menyebut "halaman ini
  memanggil endpoint itu". Cek hasil di monorepo dengan barrel, bukan hanya fixture kecil.
- URL builder di dalam fungsi (avatar, download) memang dipakai pengimpornya; konstanta config
  server tidak. Aturan yang hanya melihat bentuk URL membuang keduanya.

## Note palsu "applies middleware" di repo DevMap sendiri (2026-11-30)

### Gejala

`devmap analyze` di repo ini menulis note bahwa `analyzers/operations/index.ts` memasang
middleware NestJS, padahal file itu hanya menyebut namanya dalam string.

### Akar masalah

`projectNotes` mencocokkan teks `MiddlewareConsumer` dan `.forRoutes(` di file mana pun.

### Solusi

Note Nest hanya untuk file yang mengimpor `@nestjs/common` atau `@nestjs/core`. Ada test di
`test/operations.test.ts`.

### Pelajaran

Jalankan analyzer di repo sendiri: kode analyzer penuh dengan nama yang dicarinya.

## Panggilan hilang dari kartu kalau dua objek berbagi method (2026-12-01)

### Gejala

Kartu `getIntegrationInstallUrl` di dub tidak menyebut `slackOAuthProvider.generateAuthUrl`,
padahal handler memanggilnya.

### Akar masalah

`facts.ts` menyimpan panggilan dengan kunci deklarasi tujuan. Dua objek dari class yang sama
memakai method yang sama, jadi panggilan kedua menimpa nama panggilan pertama.

### Solusi

Kunci panggilan memuat nama panggilannya juga. Test di `test/operations.test.ts`.

### Pelajaran

Membandingkan peta lama dan baru di repo besar memunculkan perilaku yang tidak terlihat dari
fixture.

## 2026-12-04 — `doctor` selalu melaporkan server MCP gagal setelah `devmap_flow` dihapus

### Gejala

`devmap doctor` menandai server MCP gagal walau server jalan normal.

### Penyebab

`mcp/health.ts` masih menuntut `devmap_flow` di `EXPECTED_TOOLS`; tool itu sudah dihapus.

### Solusi

Daftar `EXPECTED_TOOLS` disamakan dengan 8 tool yang terdaftar.

### Pelajaran

Daftar yang ditulis tangan (`EXPECTED_TOOLS`, `AVAILABLE_COMMANDS`) harus ikut diperiksa setiap
kali tool atau command dihapus. Cari nama yang dihapus di seluruh `src/` sebelum selesai.
