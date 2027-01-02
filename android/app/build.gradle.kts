plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.soundgig.app"
    compileSdk = 35
    ndkVersion = "27.0.12077973"

    defaultConfig {
        applicationId = "com.soundgig.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 20907
        versionName = "2.9.7"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_shared")
            }
        }
    }

    signingConfigs {
        val ksPath = System.getenv("SOUNDGIG_KEYSTORE_FILE")
        if (!ksPath.isNullOrBlank() && file(ksPath).exists()) {
            create("release") {
                storeFile = file(ksPath)
                storePassword = System.getenv("SOUNDGIG_KEYSTORE_PASSWORD") ?: ""
                keyAlias = System.getenv("SOUNDGIG_KEY_ALIAS") ?: ""
                keyPassword = System.getenv("SOUNDGIG_KEY_PASSWORD") ?: ""
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            // Uses the env-supplied release keystore. Without one, the debug key is only wired in so that
            // configuration succeeds for lint/test; packaging a release APK then fails closed (see the
            // taskGraph guard below) unless -PallowDebugReleaseSigning=true is passed explicitly.
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        compose = true
        prefab = true
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

    androidResources {
        noCompress += listOf("flac", "woff2")
        // Default Thin Installer mode (-PthinApk=true): exclude all bundled .sgig banks except
        // 5 compact core starter sounds so fresh installs play immediately; remaining banks are
        // installed on demand via the In-App Soundbank Library Manager.
        // Omit -PthinApk=true only when the owner explicitly requests a full (~2 GB) offline APK.
        if (providers.gradleProperty("thinApk").orNull == "true") {
            val coreStarterBanks = setOf(
                "korg_acoustic_grand_piano.sgig",
                "korg_electric_piano_1.sgig",
                "eos_warmpad.sgig",
                "korg_string_ensemble_1.sgig",
                "sf_x5d_rock_organ.sgig"
            )
            val banksDir = file("src/main/assets/banks")
            if (banksDir.isDirectory) {
                val ignored = banksDir.listFiles()
                    ?.filter { it.isFile && it.name.endsWith(".sgig") && it.name !in coreStarterBanks }
                    ?.map { "!${it.name}" }
                    ?: emptyList()
                if (ignored.isNotEmpty()) {
                    ignoreAssetsPattern = ignored.joinToString(":")
                }
            }
        }
    }
}

// Fail closed: never produce a release artifact signed with the debug key by accident.
val allowDebugReleaseSigning = providers.gradleProperty("allowDebugReleaseSigning").orNull == "true"
gradle.taskGraph.whenReady {
    val packagesRelease = allTasks.any {
        it.project == project && it.name in setOf("assembleRelease", "bundleRelease", "packageRelease")
    }
    val hasReleaseKey = android.signingConfigs.findByName("release") != null
    if (packagesRelease && !hasReleaseKey && !allowDebugReleaseSigning) {
        throw GradleException(
            "Release signing is not configured (SOUNDGIG_KEYSTORE_FILE missing or not found). " +
                "Refusing to sign a release build with the debug key. Supply the release keystore env vars, " +
                "or pass -PallowDebugReleaseSigning=true for a throwaway local/CI verification build."
        )
    }
}

val syncTritonProgramsAsset by tasks.registering(Copy::class) {
    val sourceFile = rootProject.projectDir.parentFile.resolve("assets/triton_programs.json")
    doFirst {
        if (!sourceFile.isFile) {
            throw GradleException("Missing single-source catalog asset: ${sourceFile.absolutePath}")
        }
    }
    from(sourceFile)
    into(layout.projectDirectory.dir("src/main/assets"))
}

tasks.named("preBuild") {
    dependsOn(syncTritonProgramsAsset)
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.google.oboe:oboe:1.9.3")

    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
}
