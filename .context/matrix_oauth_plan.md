# Uygulama Planı: Matrix.org OAuth 2.0 Giriş ve Kayıt Entegrasyonu

Bu doküman, **SynapDraw** uygulamasına **Matrix.org (Matrix v1.15+ / MAS — Matrix Authentication Service)** üzerinden **OAuth 2.0 Authorization Code + PKCE (S256)** tabanlı kullanıcı kayıt ve giriş sisteminin entegre edilmesi için hazırlanmış uygulama planını tanımlar.

---

## 1. Onaylanan Mimari Kararlar

| Konu | Karar | Gerekçe |
|---|---|---|
| Erişim Politikası | **Varsayılan opsiyonel giriş + yapılandırılabilir Auth Gate** | Varsayılan olarak çalışma alanı doğrudan açılır; kullanıcı üst bardan, ana menüden veya komut paletinden Matrix ile giriş/kayıt yapabilir. `VITE_APP_REQUIRE_MATRIX_AUTH=true` ile zorunlu giriş kapısı etkinleştirilebilir. |
| OAuth 2.0 Mimarisi | **Saf SPA (Backend gerektirmeyen PKCE + DCR / Statik Client ID)** | Matrix v1.15+ `auth_metadata` (MSC2965), RFC 7591 Dinamik İstemci Kaydı (DCR), opsiyonel statik `VITE_APP_MATRIX_CLIENT_ID` (veya CIMD URL), RFC 7636 PKCE (`S256`) ve RFC 7009 token iptali ek sunucu veya yeni çalışma zamanı bağımlılığı olmadan doğrudan Web Crypto + Fetch API ile çalışır. |
| SynapDraw Kimlik Entegrasyonu | **Tam kimlik senkronizasyonu** | İlk Matrix girişinde SynapDraw hesap kayıt/profil tamamlama (ad, SDLC rolü, rol etiketi, avatar rengi), otomatik Collab kullanıcı adı senkronizasyonu, aktif proje Ekip Kadrosuna (`TeamMember`) tekil eşleme ve Matrix kimlik doğrulamalı medya avatarı. |
| Hedef Sunucu Desteği | **`matrix.org` varsayılan + herhangi bir federated homeserver / MXID** | Kullanıcı `matrix.org`, `@kullanici:matrix.org` (MXID) veya özel bir Matrix sunucu adresi girerek keşif yapabilir. |

---

## 2. Mimari Akış (OAuth 2.0 + PKCE + Kayıt & Onboarding)

```mermaid
sequenceDiagram
    autonumber
    actor User as Kullanıcı
    participant UI as SynapDraw UI (AuthModal / Button)
    participant Store as matrixAuthStore (Jotai + Storage)
    participant Client as matrixOAuthClient + matrixCrypto
    participant HS as Matrix Homeserver (.well-known / v3)
    participant MAS as Matrix Auth Service (OAuth2 / OIDC)

    User->>UI: Giriş Yap veya Kayıt Ol seçer (homeserver: matrix.org)
    UI->>Store: startMatrixOAuthFlow(mode, homeserver)
    Store->>Client: discoverMatrixServer(homeserver)
    Client->>HS: GET /.well-known/matrix/client
    HS-->>Client: m.homeserver.base_url
    Client->>HS: GET /_matrix/client/v1/auth_metadata (fallback: msc2965)
    HS-->>Client: issuer, authorization_endpoint, token_endpoint, registration_endpoint, prompt_values_supported
    alt Statik client_id yok & cache boş
        Client->>MAS: POST registration_endpoint (RFC 7591, token_endpoint_auth_method: "none")
        MAS-->>Client: client_id
    end
    Client->>Client: PKCE code_verifier & S256 code_challenge + CSRF state + deviceId üret
    Store->>Store: sessionStorage'a PendingTx kaydet (10 dk TTL)
    Store-->>MAS: Tarayıcı yönlendirmesi (mode=register & destekleniyorsa prompt=create)

    MAS-->>UI: /auth/matrix/callback?code=...&state=...
    UI->>Store: initializeMatrixAuth(ownerWindow)
    Store->>Store: CSRF state & TTL doğrula, PendingTx temizle, URL'yi temizle
    Store->>Client: exchangeAuthorizationCode(code, code_verifier)
    Client->>MAS: POST token_endpoint
    MAS-->>Client: access_token, refresh_token, expires_in
    Store->>Client: fetchMatrixIdentity(homeserverUrl, access_token)
    Client->>HS: GET /_matrix/client/v3/account/whoami & /profile/{userId}
    Client->>HS: GET /_matrix/client/v1/media/thumbnail/... (Bearer token)
    HS-->>Client: MXID, displayname, avatarDataUrl (raster)
    alt İlk SynapDraw girişi
        Store-->>UI: MatrixProfileModal aç (Kayıt / Onboarding)
        User->>UI: Ad, SDLC rolü, rol etiketi ve renk seçer
    end
    Store->>Store: Session + Account kaydet, Collab & TeamMember senkronize et
```

---

## 3. Keşif, Kayıt ve Güvenlik Kontrolleri

### 3.1 Keşif ve İstemci Kaydı (Discovery & DCR)
1. **Girdi Normalizasyonu**: `matrix.org`, `@alice:matrix.org` (sunucu adı + `login_hint`), `https://...` veya geliştirme ortamında loopback `http://localhost:...` girdileri normalize edilir; `javascript:`, `data:` ve loopback dışı düz `http:` reddedilir.
2. **Protokol Keşfi**:
   - Önce `/.well-known/matrix/client` üzerinden gerçek `m.homeserver.base_url` çözülür.
   - Ardından Matrix v1.15 `/_matrix/client/v1/auth_metadata` sorgulanır; yoksa `/_matrix/client/unstable/org.matrix.msc2965/auth_metadata` fallback yapılır.
   - Metadata içinde `issuer` olup endpoint'ler eksikse `${issuer}/.well-known/openid-configuration` ile birleştirilir.
3. **Scope Üretimi**:
   - Stabil v1: `urn:matrix:client:api:* urn:matrix:client:device:<device_id>` (yalnızca MSC2967 destekleyen sunucularda otomatik `urn:matrix:org.matrix.msc2967.client:*` uyumu).
   - MSC2965: `openid urn:matrix:org.matrix.msc2967.client:api:* urn:matrix:org.matrix.msc2967.client:device:<device_id>`.
4. **DCR vs Statik Client ID**:
   - `VITE_APP_MATRIX_CLIENT_ID` (veya modal gelişmiş ayarlardan girilen geçici değer) varsa doğrudan kullanılır (statik client ID veya MSC4191 Client ID Metadata Document URL).
   - Yoksa `registration_endpoint` üzerinden `token_endpoint_auth_method: "none"`, `grant_types: ["authorization_code", "refresh_token"]`, `response_types: ["code"]` ile dinamik kayıt yapılır ve sunucu + `redirect_uri` bazlı cache'lenir.
   - Loopback `redirect_uri` kullanıldığında `application_type: "native"`, HTTPS üretim ortamında `application_type: "web"` gönderilir; `matrix.org` veya katı MAS politikaları `localhost` kaydını reddederse kullanıcıya statik `client_id` / HTTPS tüneli yönlendirmesi sunulur.
5. **Kayıt Akışı (`prompt=create`)**:
   - Kullanıcı "Kayıt Ol" sekmesini seçtiğinde, metadata `prompt_values_supported` içinde `"create"` içeriyorsa yetkilendirme isteğine `prompt=create` eklenir.
   - OAuth dönüşünde MXID ilk kez SynapDraw yerel hesap kayıt defterinde (`synapdraw_matrix_accounts_v1`) görünüyorsa `isNewRegistration: true` işaretlenir ve kullanıcıya SynapDraw Profil Tamamlama (Onboarding) penceresi açılır.

### 3.2 Güvenlik Önlemleri
- **PKCE S256 (RFC 7636)**: 64 bayt kriptografik rastgele `code_verifier`, Web Crypto SHA-256 ile `S256` challenge.
- **CSRF State Koruması**: 32 bayt rastgele `state`, yalnızca `sessionStorage` içinde 10 dakikalık TTL ile tutulur ve callback doğrulamasında tek seferlik tüketilir.
- **URL Şema ve Köken Doğrulaması**: Tüm keşfedilen endpoint'ler (`issuer`, `authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `revocation_endpoint`, `account_management_uri`) ve `m.homeserver.base_url` güvenli URL filtresinden geçirilir.
- **Kimlik Doğrulamalı Medya (Matrix v1.11 / MSC3916)**: Avatarlar DOM `<img src>` içinde access token sızdırılmadan `Authorization: Bearer` başlığıyla `/_matrix/client/v1/media/thumbnail/...` (fallback `/_matrix/media/v3/thumbnail/...`) üzerinden indirilir; yalnızca güvenli raster MIME türleri (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) ve ≤ 512 KB boyut kabul edilir (`image/svg+xml` XSS riskine karşı engellenir).
- **Token Yenileme ve İptal**: Süre bitiminden 2 dakika önce sessiz `refresh_token` yenilemesi; çıkışta RFC 7009 `revocation_endpoint` üzerinden en iyi çaba (best-effort) token iptali.
- **Browser API Kuralları (`AGENTS.md`)**: Yeni kodda çıplak `window`/`document` yerine `ownerWindow` / ref `ownerDocument` kullanılır; Jotai için `../app-jotai` kullanılır.

---

## 4. Dosya Bazlı Uygulama Planı

### Yeni Dosyalar
- `synapdraw-app/auth/types.ts` — OAuth, keşif, oturum, hesap kayıt ve store durum tipleri
- `synapdraw-app/auth/matrixCrypto.ts` — PKCE, state, deviceId ve MXID yardımcıları
- `synapdraw-app/auth/matrixOAuthClient.ts` — Discovery, DCR, Authorization URL, Token Exchange/Refresh/Revoke, `/whoami`, `/profile` ve Authenticated Media avatar istemcisi
- `synapdraw-app/auth/matrixAuthStore.ts` — Jotai atom durumu, callback çözümleme, kalıcı oturum & hesap kaydı, Workspace/Collab senkronizasyonu
- `synapdraw-app/auth/MatrixAuthButton.tsx` — Üst çubuk giriş butonu ve hesap menüsü
- `synapdraw-app/auth/MatrixAuthModal.tsx` — Giriş / Kayıt modalı ve opsiyonel tam ekran Auth Gate
- `synapdraw-app/auth/MatrixProfileModal.tsx` — İlk kayıt onboarding ve profil düzenleme modalı
- `synapdraw-app/auth/matrixAuth.scss` — Light/Dark tema uyumlu Excalidraw Island stilleri
- `synapdraw-app/nginx.conf` — Docker/Nginx SPA callback yönlendirmesi (`try_files $uri $uri/ /index.html;`)
- `synapdraw-app/tests/matrixAuth.test.ts` — Kripto, protokol, avatar güvenlik filtresi ve store entegrasyon testleri

### Güncellenecek Dosyalar
- `synapdraw-app/vite-env.d.ts`, `.env.development`, `.env.production` — Matrix OAuth ortam değişkenleri
- `synapdraw-app/workspace/types.ts`, `synapdraw-app/workspace/workspaceStore.ts` — `TeamMember` için `matrixUserId`, `avatarUrl` ve `syncMatrixTeamMember`
- `synapdraw-app/workspace/WorkspaceTabs.tsx` — Sağ araç çubuğuna `MatrixAuthButton` yerleşimi
- `synapdraw-app/components/AppMainMenu.tsx` — Ana menüde Matrix hesap/giriş öğesi
- `synapdraw-app/App.tsx` — Mount sırasında callback/oturum başlatma, Collab kullanıcı adı senkronu, CommandPalette komutu, modal ve Auth Gate entegrasyonu
- `packages/excalidraw/locales/en.json`, `packages/excalidraw/locales/tr-TR.json` — `sdlc.matrixAuth` çok dilli metinler
- `Dockerfile`, `vercel.json` — `/auth/matrix/callback` SPA rewrite/fallback desteği

---

## 5. Doğrulama Planı

1. **Birim ve Entegrasyon Testleri (`vitest`)**:
   - `synapdraw-app/tests/matrixAuth.test.ts` ile PKCE RFC 7636 test vektörü, MXID/homeserver normalizasyonu, v1/MSC2965/OIDC discovery fallback, DCR `web` vs `native`, `prompt=create`, token yenileme/iptal, authenticated media avatar raster doğrulama, callback ile ilk kayıt onboarding ve mevcut kullanıcı girişi, CSRF state ve süre aşımı reddi test edilir.
   - Regresyon için mevcut testler (`sanitize.test.ts` vb.) çalıştırılır.
2. **Tip ve Kod Kalitesi Kontrolleri**:
   - `tsc --noEmit` ile katı TypeScript kontrolü.
   - `eslint --max-warnings=0` ile etkilenen ve yeni oluşturulan tüm dosyaların sıfır hata/uyarı ile geçmesi.
   - Yerelleştirme JSON dosyalarının (`en.json`, `tr-TR.json`) geçerli JSON olarak ayrıştırılması ve SCSS derleme kontrolü.
3. **Production Build Doğrulaması**:
   - Vite build (`vite build`) ile SPA paketlemesinin hatasız üretilmesi.
