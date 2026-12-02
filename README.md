# Catail PDF

PDF'leri bilgisayarında düzenlemek için küçük bir Windows aracı: sayfaları diz, birleştir, döndür; üstüne yaz, çiz,
vurgula ve imzala. Dosyaların hiçbir yere yüklenmez; uygulama internete hiç bağlanmaz.

- Ücretsiz ve açık kaynak (MIT). Hesap yok, reklam yok.
- Catail'in kedi temaları ve pati imleçleri; istersen Catail-SS'in kedisini ve dilini kendiliğinden kullanır.

## Ne yapar

- **Aç · Ekle · Kaydet:** bir ya da birkaç PDF'i (ve PNG/JPG resimleri) açar, sona başkalarını ekler, sonucu yeni bir PDF
  olarak kaydeder. Asıl dosyaya dokunmaz; önerilen ad `rapor (düzenlendi).pdf` olur.
- **Sayfalar:** soldaki listede sürükleyerek sırala; seçilenleri döndür, çoğalt, sil ya da **ayrı bir PDF olarak kaydet**.
  Boş sayfa ekle.
- **Araçlar:** seç ve taşı, yazı, kalem, vurgulayıcı, kutu, beyaz kutu (bir yeri gizlemek için), imza (bir kez çiz, istediğin
  yere koy) ve resim (kaşe, logo).
- **Sayfanın kendi yazısı:** seç ve taşı aracında fareyle seçilip kopyalanır. **Yazıyı düzenle** aracında bir yazıya tıklayınca
  aynı yerde, aynı boyut ve renkte düzenlenir; seçilen yazı Delete ile silinir.
- Geri al / yinele (Ctrl+Z, Ctrl+Y), Ctrl+S kaydet, Ctrl+O aç, Delete seçili işareti siler; Ctrl + tekerlek yakınlaştırır.
- Kaydettikten sonra **Klasörde göster**; Catail-SS yüklüyse **Catail-SS kuyruğuna ekle**.
- Pencereye dosya sürükleyip bırakılabilir. Kurulum, Windows'un **Birlikte aç** listesine "Catail PDF"i ekler; varsayılan
  PDF uygulamanı değiştirmez.

Kaydedilen PDF'te sayfaların yazısı yazı olarak kalır (sayfalar resme çevrilmez). Eklenen yazılar Windows'un kendi yazı tipiyle
(Segoe UI) gömülür, böylece ğ, ş, ı gibi harfler doğru çıkar.

Değiştirilen ya da silinen yazının glifleri kaydederken sayfanın içerik akışından çıkarılır (`lib/pageText.ts`); satırın kalanı
yerinden oynamaz. Yerine yeni yazı Windows'un yazı tipiyle (Segoe UI, Times New Roman ya da Courier New) yazılır ve eski yerin
üstü sayfanın renginde bir kutuyla kapatılır. Glifler ancak genişlikleri bilinen yazı tiplerinde çıkarılabilir (`/Widths`'li
basit yazı tipleri, 14 standart yazı tipi, Identity-H bileşik yazı tipleri); form (XObject) içindeki yazı, Type 3 yazı tipleri ve
taranmış sayfalar yalnızca kapatılır ve kaydederken bu söylenir.

Bilinen sınırlar: parolalı PDF'ler açılmaz; düzenlemeye karşı korumalı PDF'ler açılır ama kaydedilemez. Düzenlenen yazı PDF'in
özgün yazı tipini korumaz.

## Sürüm çıkarmak

1. `package.json`, `src-tauri/Cargo.toml` ve `src-tauri/tauri.conf.json` içindeki sürümü yükselt, commit et, `vX.Y.Z` etiketini gönder.
2. GitHub Actions (`.github/workflows/release.yml`) testleri çalıştırır, kurulum dosyasını derler ve yayımlar.
3. **İmza:** depoda (ya da bir kez organizasyonda) `TAURI_SIGNING_PRIVATE_KEY` secret'ı stüdyonun güncelleme anahtarının
   içeriğiyle tanımlıysa kurulum dosyasının `.sig` dosyası da çıkar. Launcher kurmadan önce bu imzayı doğrular.

Yerelde imzalı derleme:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "$env:USERPROFILE\.tauri\catail.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
npx tauri build --config src-tauri/tauri.signing.conf.json
```

## Geliştirme

```powershell
npm install
npm run tauri dev        # uygulamayı geliştirme modunda açar
npm test                 # arayüz testleri (vitest)
cd src-tauri
cargo test               # Rust testleri
cargo clippy --all-targets -- -D warnings
```

`npm run dev` tarayıcıda da açılır (port 1450); Tauri yokken komutlar `src/lib/devMocks.ts` ile örnek yanıt verir: "Aç"
pdf-lib ile üretilmiş örnek bir PDF açar, kaydetme baytları `window.__lastSave` içine koyar (`?open` örnekle başlar).

## Yapı

```
src-tauri/src/
  lib.rs          Tauri kurulumu, tek pencere, açılış dosyaları
  commands.rs     Dosya okuma/yazma, sistem yazı tipi, Catail-SS'e gönderme
  bridge.rs       Stüdyonun uygulamaları arasındaki yerel köprü (diğer depolarla aynı dosya)
src-tauri/windows/hooks.nsh   "Birlikte aç" kaydı
src/
  App.tsx                 Araç çubuğu, açma/kaydetme, kısayollar
  components/             Sayfa, yazı katmanı, işaret katmanı, sayfa listesi, imza, tema paneli, onay penceresi
  lib/model.ts            Belge: sayfalar, işaretler, geri al/yinele
  lib/exportPdf.ts        pdf-lib ile kaydetme
  lib/pageText.ts         Düzenlenen yazının gliflerini sayfanın içerik akışından çıkarma
  lib/textRuns.ts         Sayfanın yazısı (pdf.js) sayfa koordinatlarında, renk okuma
  lib/files.ts            pdf.js ile açma ve çizme, resimler
  i18n/                   tr.json, en.json
  assets/                 Catail'den: tema, kediler, pati imleçleri, logolar
```

## Lisans

MIT. Bkz. [LICENSE](LICENSE).
