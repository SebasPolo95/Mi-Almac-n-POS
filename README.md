# MI ALMACÉN POS

Sistema profesional de Punto de Venta (POS) **offline-first** para almacenes y kioscos en Argentina (moneda ARS, idioma español), preparado para **Windows**, **Android** e **iOS (iPhone/iPad)**.

## 1. Requisitos previos (una sola vez)
1. Instalar **Node.js** (versión 18 o superior LTS) desde https://nodejs.org.
2. Descomprimir este proyecto en una carpeta, por ejemplo `C:\mi-almacen-pos`.
3. Abrir una terminal dentro de esa carpeta y ejecutar:
   ```bash
   npm install
   ```

---

## 2. Usar en Windows (2 opciones)

### Opción A: Web / PWA instalable (más rápida)
```bash
npm run dev
```
Abrí Chrome o Edge en `http://localhost:5173` y hacé clic en el ícono de **Instalar MI ALMACÉN POS** en la barra de direcciones.

### Opción B: Programa nativo de Windows (`.exe`)
Para generar el instalador tradicional de Windows (`.exe`) y la versión portable:
```bash
npm run windows:build
```
El instalador se guardará en la carpeta `release/`.

---

## 3. Usar en Android (2 opciones)

### Opción A: App PWA instalable (sin cables ni compilación)
1. Publicá la web con `npm run build` (por ejemplo en Vercel, Netlify o Cloudflare Pages con HTTPS gratuito).
2. Abrí el enlace en Chrome desde tu celular o tablet Android.
3. Tocá el menú `⋮` → **Instalar aplicación**. Queda instalada con ícono propio y funciona **sin internet**.

### Opción B: App nativa Android (`.apk` con Capacitor)
Requiere tener **Android Studio** instalado en la computadora:
```bash
npm run android:add
npm run android:sync
npm run android:open
```
En Android Studio elegí **Build → Build Bundle(s) / APK(s) → Build APK(s)** para generar tu instalador `.apk`.

---

## 4. Usar en iOS — iPhone y iPad (2 opciones)

### Opción A: App PWA desde Safari (gratis y al instante, sin Mac)
1. Abrí el enlace HTTPS de tu sistema en **Safari** desde el iPhone o iPad.
2. Tocá el botón **Compartir** (el cuadrado con la flecha hacia arriba) → **Agregar a inicio**.
3. Queda instalada en la pantalla principal como app de pantalla completa y funciona **sin internet** (incluyendo escaneo de códigos con cámara).

### Opción B: App nativa iOS / App Store (con Capacitor)
Requiere una computadora **Mac con Xcode** instalado:
```bash
npm run ios:add
npm run ios:sync
npm run ios:open
```
Desde Xcode podés instalarla directo en tu iPhone/iPad o subirla a App Store Connect.

---

## 5. Conectar Supabase (Base de datos en la nube y multi-dispositivo)
1. Creá una cuenta gratuita en https://supabase.com y creá un proyecto nuevo.
2. En **SQL Editor**, pegá el contenido completo de `supabase/schema.sql` y ejecutalo (**Run**).
3. En **Project Settings → API**, copiá `Project URL` y `anon public key` (nunca uses `service_role` en el frontend).
4. Copiá `.env.example` como `.env` y pegá esos dos valores.
5. Reiniciá o volvé a compilar el proyecto.

## 6. Aclaración sobre comprobantes
Los tickets generados son **comprobantes internos no válidos como factura fiscal** (no simulan ni reemplazan la facturación electrónica de ARCA).
