import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application") version "8.11.0"
    id("org.jetbrains.kotlin.android") version "2.1.20"
}

android {
    namespace = "dev.appgame.paint"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.appgame.paint"
        // 30 for WindowInsetsController; gesture exclusion needs 29.
        minSdk = 30
        targetSdk = 35
        versionCode = 1
        versionName = "0.1"
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/paint-assets"))
}

val paintDistDir = layout.projectDirectory.dir("../paint/dist")
val syncPaintWebAssets = tasks.register<Sync>("syncPaintWebAssets") {
    doFirst {
        val index = paintDistDir.file("index.html").asFile
        check(index.isFile) {
            "Missing ${index.path}. Run `pnpm --filter @app-game/paint build` before building the Android APK."
        }
    }
    from(paintDistDir) {
        // The APK already bundles every file locally; browser PWA service workers are unnecessary offline.
        exclude("sw.js", "workbox-*.js", "manifest.webmanifest")
    }
    into(layout.buildDirectory.dir("generated/paint-assets"))
}

tasks.named("preBuild") {
    dependsOn(syncPaintWebAssets)
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
    }
}

dependencies {
    // WebViewCompat.addWebMessageListener: the page bridge with an origin allowlist.
    implementation("androidx.webkit:webkit:1.12.1")
    // FileProvider: gives other apps the pictures Paint shares.
    implementation("androidx.core:core:1.13.1")
}
