# Teknik Mimari ve Entegrasyon Dokümantasyonu: Matrix.org OAuth 2.0 Giriş & Kayıt

Uygulama planı: [`matrix_oauth_plan.md`](./matrix_oauth_plan.md)

Bu doküman, **SynapDraw** uygulamasına **Matrix.org (Matrix v1.15+ / MAS — Matrix Authentication Service)** uyumlu **OAuth 2.0 Authorization Code + PKCE (`S256`)** tabanlı kullanıcı kayıt, giriş, oturum yönetimi ve kimlik senkronizasyonu altyapısının nasıl hayata geçirildiğini teknik ayrıntılarıyla belgeler.

---

## 1. Genel Mimari Özeti

Entegrasyon, ek sunucu veya harici OAuth kütüphanesi bağımlılığı olmadan **Saf SPA (Web Crypto + Fetch API)** mimarisiyle kurulmuştur:

- **Protokol Desteği**: Matrix v1.15 (`/_matrix/client/v1/auth_metadata`), MSC2965 fallback (`/_matrix/client/unstable/org.matrix.msc2965/auth_metadata`), `/.well-known/matrix/client` homeserver keşfi, `/.well-known/openid-configuration` birleştirme, RFC 7591 Dinamik İstemci Kaydı (DCR), opsiyonel statik `client_id` / CIMD URL desteği, RFC 7636 PKCE (`S256`) ve RFC 7009 token iptali.
- **Kayıt & Giriş**: "Kayıt Ol" sekmesinde sunucu `prompt_values_supported` içinde `"create"` bildiriyorsa yetkilendirme URL'sine `prompt=create` eklenir. OAuth dönüşünde MXID SynapDraw'da ilk kez görülüyorsa `isNewRegistration: true` işaretlenir ve kullanıcıya **SynapDraw Profil Tamamlama (Onboarding)** modalı (`MatrixProfileModal`) açılır.
- **Erişim Politikası**: Varsayılan olarak çalışma alanı doğrudan açılır ve kullanıcı üst çubuk, ana menü veya komut paletinden Matrix ile giriş/kayıt yapabilir. `VITE_APP_REQUIRE_MATRIX_AUTH=true` ayarlandığında oturum açılana kadar tam ekran kilitli **Auth Gate** etkinleşir.
- **Tam Çalışma Alanı Entegrasyonu**: Giriş ve profil kaydı tamamlandığında `displayName` değeri **Live Collaboration (Collab)** kullanıcı adına yazılır ve aktif projedeki **Ekip Kadrosuna (`TeamMember`)** `matrixUserId` üzerinden tekil (tekrarsız) olarak senkronize edilir.

---

## 2. Dosya ve Modül Haritası

### Yeni Oluşturulan Dosyalar (`synapdraw-app/auth/`, `synapdraw-app/tests/`, `synapdraw-app/nginx.conf`)

| Dosya | Sorumluluk |
|---|---|
| [`synapdraw-app/auth/types.ts`](../synapdraw-app/auth/types.ts) | `MatrixAuthMetadata`, `MatrixDiscoveredServer`, `MatrixPendingAuthTransaction`, `MatrixTokenSet`, `MatrixUserProfile`, `SynapDrawMatrixAccount`, `MatrixAuthSession`, `MatrixAuthState`, `MatrixOAuthConfig` tipleri |
| [`synapdraw-app/auth/matrixCrypto.ts`](../synapdraw-app/auth/matrixCrypto.ts) | Yığın taşması olmadan `bytesToBase64`, `base64UrlEncode`, RFC 7636 `generateCodeVerifier` (64 karakter), `deriveCodeChallengeS256`, `generateStateToken`, `generateMatrixDeviceId` (`SYNAPDRAW_*`) ve `parseMatrixUserId` |
| [`synapdraw-app/auth/matrixOAuthClient.ts`](../synapdraw-app/auth/matrixOAuthClient.ts) | `normalizeHomeserverInput`, `discoverMatrixServer`, `buildMatrixOAuthScope`, `registerDynamicClient`, `buildAuthorizationUrl`, `exchangeAuthorizationCode`, `refreshAccessToken`, `revokeMatrixToken`, `parseMxcUri`, `fetchMatrixAvatarDataUrl` ve `fetchMatrixIdentity` |
| [`synapdraw-app/auth/matrixAuthStore.ts`](../synapdraw-app/auth/matrixAuthStore.ts) | `matrixAuthStateAtom` (Jotai via `../app-jotai`), callback işleme (`initializeMatrixAuth`), `startMatrixOAuthFlow`, `completeAccountOnboarding`, `refreshMatrixSession`, `logoutMatrixSession`, `syncMatrixUserWithWorkspace` ve sekmeler arası `storage` senkronu |
| [`synapdraw-app/auth/MatrixAuthButton.tsx`](../synapdraw-app/auth/MatrixAuthButton.tsx) | `MatrixLogoIcon`, üst bar giriş/hesap butonu, avatar/baş harf rozeti ve `.Island` hesap menüsü (profil düzenleme, `account_management_uri`, oturum yenileme, çıkış) |
| [`synapdraw-app/auth/MatrixAuthModal.tsx`](../synapdraw-app/auth/MatrixAuthModal.tsx) | Giriş / Kayıt sekmeli OAuth modalı ve `isGateMode` tam ekran kilidi; canlı sunucu keşif testi (`Test Discovery`), gelişmiş statik `client_id` / `redirect_uri` kopyalama ve localhost DCR uyarısı |
| [`synapdraw-app/auth/MatrixProfileModal.tsx`](../synapdraw-app/auth/MatrixProfileModal.tsx) | İlk Matrix girişinde SynapDraw kayıt (onboarding) ve profil düzenleme modalı (`displayName`, SDLC `role`, `roleLabel`, `avatarColor`) |
| [`synapdraw-app/auth/matrixAuth.scss`](../synapdraw-app/auth/matrixAuth.scss) | Excalidraw tema değişkenleri ve `.theme--dark` uyumlu UI stilleri |
| [`synapdraw-app/nginx.conf`](../synapdraw-app/nginx.conf) | Nginx SPA yönlendirmesi (`try_files $uri $uri/ /index.html;` ve `/auth/matrix/callback`) |
| [`synapdraw-app/tests/matrixAuth.test.ts`](../synapdraw-app/tests/matrixAuth.test.ts) | Kripto (RFC 7636 vektörü), keşif/DCR, avatar SVG XSS koruması ve tam store callback/onboarding/refresh/logout testleri |

### Güncellenen Dosyalar

| Dosya | Değişiklik |
|---|---|
| [`synapdraw-app/workspace/types.ts`](../synapdraw-app/workspace/types.ts) | `TeamMember` arayüzüne `matrixUserId?: string` ve `avatarUrl?: string` eklendi |
| [`synapdraw-app/workspace/workspaceStore.ts`](../synapdraw-app/workspace/workspaceStore.ts) | `syncMatrixTeamMember` eklendi — aynı `matrixUserId` için mevcut ekip üyesini günceller, yoksa yeni `human` üye ekler |
| [`synapdraw-app/workspace/WorkspaceTabs.tsx`](../synapdraw-app/workspace/WorkspaceTabs.tsx) | Sağ araç çubuğuna `<MatrixAuthButton />` eklendi |
| [`synapdraw-app/components/AppMainMenu.tsx`](../synapdraw-app/components/AppMainMenu.tsx) | Ana menüye Matrix Giriş / Hesap öğesi eklendi |
| [`synapdraw-app/App.tsx`](../synapdraw-app/App.tsx) | `appWrapperRef` üzerinden `ownerDocument.defaultView` alınarak `initializeMatrixAuth` çalıştırılır (StrictMode korumalı `matrixInitRef`), `collabAPI.setUsername` senkronize edilir, `CommandPalette` komutu, `<MatrixAuthModal>` ve `<MatrixProfileModal>` render edilir |
| [`synapdraw-app/vite-env.d.ts`](../synapdraw-app/vite-env.d.ts), [`.env.development`](../.env.development), [`.env.production`](../.env.production) | `VITE_APP_MATRIX_HOMESERVER`, `VITE_APP_MATRIX_REDIRECT_PATH`, `VITE_APP_MATRIX_CLIENT_ID`, `VITE_APP_MATRIX_CLIENT_URI`, `VITE_APP_REQUIRE_MATRIX_AUTH` tanımlandı |
| [`packages/excalidraw/locales/en.json`](../packages/excalidraw/locales/en.json), [`packages/excalidraw/locales/tr-TR.json`](../packages/excalidraw/locales/tr-TR.json) | `sdlc.matrixAuth` altında İngilizce ve Türkçe metinler eklendi |
| [`Dockerfile`](../Dockerfile), [`vercel.json`](../vercel.json) | `/auth/matrix/callback` rotasının `index.html`'e düşmesi için Nginx konfigürasyonu ve Vercel rewrite eklendi |

---

## 3. Veri Modelleri ve Depolama Şeması

| Depolama | Anahtar | İçerik & Yaşam Döngüsü |
|---|---|---|
| `sessionStorage` | `synapdraw_matrix_pending_tx_v1` | Geçici OAuth işlem kaydı (`state`, `codeVerifier`, `redirectUri`, `clientId`, `tokenEndpoint`, `deviceId`, `mode`, `createdAt`, `returnToUrl`). **10 dakika** TTL geçerlidir; callback'te tek seferde okunup silinir. |
| `localStorage` | `synapdraw_matrix_session_v1` | Aktif oturum (`matrixUserId`, `accessToken`, `refreshToken`, `expiresAt`, `clientId`, `deviceId`, `tokenEndpoint`, `revocationEndpoint`, `accountManagementUri`, `isNewRegistration`). Çıkışta veya geçersiz refresh sonrası silinir. |
| `localStorage` | `synapdraw_matrix_accounts_v1` | MXID bazlı SynapDraw hesap kayıt defteri (`Record<string, SynapDrawMatrixAccount>`). Kullanıcının özel `displayName`, `role`, `roleLabel`, `avatarColor`, `registeredAt`, `onboarded` bilgilerini korur; çıkış sonrasında bile sonraki girişlerde profil korunur. |
| `localStorage` | `synapdraw_matrix_dcr_clients_v1` | `${issuer}::${redirectUri}` anahtarıyla önbelleğe alınmış RFC 7591 dinamik `client_id` kayıtları. |

---

## 4. Uçtan Uca Teknik Akışlar

### 4.1 Giriş / Kayıt, Callback Doğrulama ve Onboarding Akışı

```mermaid
flowchart TD
    A[Kullanıcı Giriş / Kayıt Tetikler] --> B[normalizeHomeserverInput]
    B --> C{.well-known/matrix/client}
    C --> D[/_matrix/client/v1/auth_metadata]
    D -- 404/hata --> E[/_matrix/client/unstable/org.matrix.msc2965/auth_metadata]
    D -- OK --> F{Static client_id veya cache?}
    E -- OK --> F
    F -- Yok --> G[POST registration_endpoint - RFC 7591]
    F -- Var --> H[PKCE code_verifier + S256 + state + deviceId]
    G --> H
    H --> I[sessionStorage: synapdraw_matrix_pending_tx_v1]
    I --> J[Redirect authorization_endpoint]
    J --> K[/auth/matrix/callback?code=...&state=.../]
    K --> L{State eşleşti & TTL <= 10 dk?}
    L -- Hayır --> M[PendingTx sil, hata göster]
    L -- Evet --> N[URL temizle history.replaceState]
    N --> O[POST token_endpoint - code_verifier]
    O --> P[GET /v3/account/whoami & /v3/profile]
    P --> Q[GET /v1/media/thumbnail - Bearer + MIME/Boyut filtresi]
    Q --> R{MXID accounts içinde var mı?}
    R -- İlk giriş --> S[isNewRegistration=true -> MatrixProfileModal Onboarding]
    R -- Mevcut hesap --> T[Kayıtlı rol ve profili koru]
    S --> U[Collab kullanıcı adı + syncMatrixTeamMember]
    T --> U
```

### 4.2 Oturum Yenileme, Sekme Senkronu ve Çıkış (Revocation)

- **Sessiz Yenileme**: Uygulama açılışında aktif oturumun bitişine **2 dakikadan az** kalmışsa (`REFRESH_THRESHOLD_MS = 120_000`) ve `refreshToken` varsa `refreshAccessToken` otomatik çağrılır. Sunucu yeni `refresh_token` döndürürse döner, döndürmezse önceki `refreshToken` korunur.
- **Sekmeler Arası Senkron**: `attachCrossTabStorageSync(ownerWindow)` üzerinden `storage` olayı dinlenir; bir sekmede giriş veya çıkış yapıldığında diğer açık SynapDraw sekmeleri anında güncellenir.
- **Güvenli Çıkış**: `logoutMatrixSession` hem `refresh_token` hem `access_token` için RFC 7009 `revocation_endpoint` çağrısını en iyi çaba (best-effort) olarak çalıştırır, `synapdraw_matrix_session_v1` ve `synapdraw_matrix_pending_tx_v1` anahtarlarını temizler, ancak `synapdraw_matrix_accounts_v1` kayıt defterini sonraki girişlerde rol/profil kaybı olmaması için saklar.

---

## 5. Uygulanan Güvenlik Kontrolleri

1. **PKCE S256 (RFC 7636)**: 64 karakterlik unreserved rastgele `code_verifier` ve `crypto.subtle.digest("SHA-256")` ile türetilen `S256` challenge.
2. **Tek Kullanımlık CSRF `state` & Zaman Aşımı**: 32 bayt rastgele `state`, yalnızca `sessionStorage`'da 10 dakikalık TTL ile saklanır ve callback'te doğrulama başarısız olsa bile anında tüketilir.
3. **URL Şema Doğrulaması (`isSafeHttpUrl`)**: Keşfedilen `m.homeserver.base_url`, `issuer`, `authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `revocation_endpoint` ve `account_management_uri` alanlarında yalnızca `https:` (ve geliştirme için loopback `http://localhost` / `127.0.0.1` / `[::1]`) kabul edilir.
4. **Authenticated Media & XSS Koruması**: Matrix v1.11 (`/ _matrix/client/v1/media/thumbnail/...`, 404 durumunda `/_matrix/media/v3/thumbnail/...`) `Authorization: Bearer` başlığı ile çekilir (access token `<img src>` URL'sine yazılmaz). Yalnızca raster görseller (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) ve **≤ 512 KB** boyut kabul edilir; `image/svg+xml` veya HTML yanıtları reddedilir.
5. **Proje Kuralları (`AGENTS.md` & ESLint)**: Tüm yeni kodda global `window`/`document` yerine `ownerWindow` / `ref.current?.ownerDocument?.defaultView` kullanıldı; Jotai erişimleri `../app-jotai` üzerinden sağlandı.

---

## 6. Ortam Değişkenleri ve Dağıtım Notları

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `VITE_APP_MATRIX_HOMESERVER` | `matrix.org` | Varsayılan Matrix homeserver veya tam HTTPS URL |
| `VITE_APP_MATRIX_REDIRECT_PATH` | `/auth/matrix/callback` | SPA OAuth dönüş yolu (`origin + path` dinamik hesaplanır) |
| `VITE_APP_MATRIX_CLIENT_ID` | *(boş)* | Opsiyonel statik OAuth Client ID veya MSC4191 CIMD HTTPS URL'si |
| `VITE_APP_MATRIX_CLIENT_URI` | *(boş)* | Opsiyonel HTTPS `client_uri` (DCR meta verisi için) |
| `VITE_APP_REQUIRE_MATRIX_AUTH` | `false` | `true` yapıldığında tam ekran zorunlu Auth Gate açılır |

> [!NOTE]
> **Localhost Geliştirme ve DCR Notu:** `http://localhost:...` dönüş adresi kullanıldığında istemci DCR yükünü `application_type: "native"` olarak gönderir. Ancak `matrix.org` veya katı MAS politikaları (`allow_insecure_uris: false`) plain HTTP loopback `redirect_uris` kaydını reddedebilir. Bu durumda yerel test için HTTPS tüneli veya önceden kayıtlı `VITE_APP_MATRIX_CLIENT_ID` (ya da modal içindeki *Gelişmiş OAuth Ayarları -> Statik Client ID*) kullanılabilir.

---

## 7. Doğrulama ve Test Sonuçları

Son düzenlemeler sonrası tüm kontroller çalıştırılarak aşağıdaki sonuçlar elde edilmiştir:

| Kontrol | Komut | Sonuç |
|---|---|---|
| TypeScript Tip Kontrolü | `node ./node_modules/typescript/bin/tsc --noEmit` | **Başarılı** (Çıkış kodu `0`) |
| ESLint (Sıfır Uyarı) | `node ./node_modules/eslint/bin/eslint.js --max-warnings=0 synapdraw-app/auth synapdraw-app/tests/matrixAuth.test.ts synapdraw-app/components/AppMainMenu.tsx` | **Başarılı** (`0` hata, `0` uyarı) |
| Birim & Regresyon Testleri | `node ./node_modules/vitest/vitest.mjs run synapdraw-app/tests/matrixAuth.test.ts synapdraw-app/tests/sanitize.test.ts synapdraw-app/tests/collab.test.tsx synapdraw-app/tests/LanguageList.test.tsx` | **Başarılı** (`4/4` dosya, `25/25` test: `matrixAuth.test.ts` `12/12`, `sanitize.test.ts` `10/10`, `collab.test.tsx` `2/2`, `LanguageList.test.tsx` `1/1`) |
| JSON & SCSS Doğrulaması | `JSON.parse` (`en.json`, `tr-TR.json`, `vercel.json`) ve `sass.exe` (`matrixAuth.scss`) | **Başarılı** |
| Production SPA Build | `vite build --mode production` (`VITE_APP_DISABLE_SENTRY=true`) | **Başarılı** (`25.92s`, PWA SW dahil) |

*(Not: Mevcut `synapdraw-app/tests/MobileMenu.test.tsx` dosyası, daha önceki SynapDraw logo markalama değişikliğinden kaynaklı güncellenmemiş `MobileMenu.test.tsx.snap` snapshot dosyası nedeniyle Matrix Auth değişikliklerinden bağımsız olarak snapshot uyumsuzluğu bildirmektedir.)*
