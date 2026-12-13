# Jaini Food Android app

This Android Trusted Web Activity opens `https://jaini-food.onrender.com/`. Customer accounts, orders, and reservations remain on the existing hosted service; the Android package contains no database credentials.

## Requirements

- JDK 17
- Android SDK Platform 36 and Build Tools 35+
- The Gradle wrapper in this folder downloads Gradle 8.13

Open this `android` folder in Android Studio or use its Gradle wrapper.

## Local testing

Run `gradlew.bat assembleDebug`. The APK is written to:

`app/build/outputs/apk/debug/app-debug.apk`

## Signed Google Play bundle

Create and safeguard a dedicated upload key. Run this from the repository root in PowerShell; `keytool` prompts for the keystore password without putting it in the command:

```powershell
keytool -genkeypair -v `
  -keystore android\jaini-food-upload.p12 `
  -storetype PKCS12 `
  -keyalg RSA -keysize 2048 -validity 10000 `
  -alias jaini-food-upload
```

Keep the `.p12` file private and backed up. Copy `android\keystore.properties.example` to `android\keystore.properties` and set the password and key alias to the values you chose. That file and the keystore are ignored by Git; never commit them or lose the upload key. If the keystore password prompt asks for a separate key password, set it to the same password for PKCS12.

Build the upload bundle:

`gradlew.bat bundleRelease`

The signed bundle is written to `app\build\outputs\bundle\release\app-release.aab`. Enrol in Google Play App Signing when creating the Play Console release. Use the Play Console **app signing certificate** fingerprint—not the upload-key fingerprint—for the TWA website association.

## Trusted Web Activity domain association

The website's `/.well-known/assetlinks.json` endpoint is prepared but returns 404 until configured. After Play Console generates the app-signing certificate, set the Render environment variable `ANDROID_ASSET_LINKS_SHA256_FINGERPRINT` to its colon-separated SHA-256 fingerprint, then deploy the website change. Verify the endpoint publicly returns a statement for package `com.jainifood.app`. Without a valid association, Chrome falls back to a visible browser Custom Tab; the site and its sign-in still work.

## Before Play review

- Create a Play Console developer account and complete its identity and testing requirements.
- Use a unique package name you control; `com.jainifood.app` is the current default.
- Finalize and review the public privacy policy at `https://jaini-food.onrender.com/privacy`; confirm its contact links and data-handling statements before relying on it in Play Console.
- Complete the store listing, icon, phone screenshots, category, content rating, app-access instructions, and Data safety form based on the production service. The current checkout is explicitly a demo and does not process payments.
- Test the signed bundle on actual phones, including password login, OTP email delivery, Google/GitHub OAuth, external links, and navigation/back behavior.

Google Play may require additional testing or policy review. Building a valid bundle does not guarantee app approval.
