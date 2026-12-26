package tw.onceover.photoactions

import android.content.ContentResolver
import android.location.Geocoder
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import java.util.Locale
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import android.os.Build
import android.provider.MediaStore
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class UnsupportedException : CodedException("ERR_TRASH_UNSUPPORTED", "System trash needs Android 11 (API 30) or newer", null)

class VaultItem : Record {
  @Field val name: String = ""
  @Field val sha256: String = ""
  @Field val mediaType: String = "image"
  @Field val displayName: String? = null
  @Field val relativePath: String? = null
  @Field val mimeType: String? = null
  @Field val dateTaken: Double? = null
}

class PhotoActionsModule : Module() {
  private lateinit var trashLauncher: AppContextActivityResultLauncher<TrashInput, Boolean>

  private val resolver: ContentResolver
    get() = appContext.reactContext?.contentResolver ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("PhotoActions")

    Function("trashSupported") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    }

    AsyncFunction("trash") Coroutine { uris: List<String> ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) throw UnsupportedException()
      if (uris.isEmpty()) return@Coroutine true
      trashLauncher.launch(TrashInput(uris, TrashInput.Action.TRASH))
    }

    // 查單一網址時 MediaStore 會連垃圾桶裡的一起回傳，所以要看 IS_TRASHED，不能只看查不查得到
    // present：在相簿裡；trashed：在系統垃圾桶；gone：不在了；unknown：查不出來（不能當成刪掉，也不能當成還在）
    AsyncFunction("presence") Coroutine { uris: List<String> ->
      withContext(Dispatchers.IO) {
        uris.map { presence(Uri.parse(it)) }
      }
    }

    // ───── 上鎖相簿（Android 11+） ─────
    Function("vaultBaseUri") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) vault().baseUri else null
    }

    AsyncFunction("vaultCopyIn") Coroutine { uri: String, name: String ->
      withContext(Dispatchers.IO) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) throw UnsupportedException()
        vault().copyIn(uri, name)
      }
    }

    // 原檔已經複製並比對過之後才能呼叫
    AsyncFunction("deleteOriginals") Coroutine { uris: List<String> ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) throw UnsupportedException()
      if (uris.isEmpty()) return@Coroutine true
      trashLauncher.launch(TrashInput(uris, TrashInput.Action.DELETE))
    }

    AsyncFunction("vaultExists") Coroutine { names: List<String> ->
      withContext(Dispatchers.IO) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) throw UnsupportedException()
        vault().let { v -> names.map { v.exists(it) } }
      }
    }

    AsyncFunction("vaultRemove") Coroutine { name: String ->
      withContext(Dispatchers.IO) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) throw UnsupportedException()
        vault().remove(name)
      }
    }

    AsyncFunction("vaultRestore") Coroutine { item: VaultItem ->
      withContext(Dispatchers.IO) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) throw UnsupportedException()
        vault().restore(item.name, item.sha256, item.mediaType, item.displayName, item.relativePath, item.mimeType, item.dateTaken?.toLong())
      }
    }

    AsyncFunction("fileSizes") Coroutine { uris: List<String> ->
      withContext(Dispatchers.IO) {
        uris.map { querySize(Uri.parse(it)) }
      }
    }

    // 照片拍攝地點（EXIF GPS）。Android 10+ 一定要 setRequireOriginal，否則系統會把 GPS 抹掉；
    // 這需要 ACCESS_MEDIA_LOCATION（跟相簿權限一起請求，沒有另外的視窗）。拿不到就是 null。
    AsyncFunction("locations") Coroutine { uris: List<String> ->
      withContext(Dispatchers.IO) {
        uris.map { readLocation(Uri.parse(it)) }
      }
    }

    // 座標 → 地名。用系統的 Geocoder，不需要定位權限。
    AsyncFunction("placeName") Coroutine { latitude: Double, longitude: Double ->
      reverseGeocode(latitude, longitude)
    }

    RegisterActivityContracts {
      trashLauncher = registerForActivityResult(TrashContract { resolver })
    }
  }

  private fun readLocation(uri: Uri): Map<String, Double>? = try {
    val original = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) MediaStore.setRequireOriginal(uri) else uri
    resolver.openInputStream(original)?.use { stream ->
      ExifInterface(stream).latLong?.let { (lat, lng) ->
        if (lat == 0.0 && lng == 0.0) null else mapOf("latitude" to lat, "longitude" to lng)
      }
    }
  } catch (e: Exception) {
    null // 沒有 ACCESS_MEDIA_LOCATION（SecurityException）、檔案壞掉、不是 JPEG/HEIC
  }

  private suspend fun reverseGeocode(lat: Double, lng: Double): Map<String, String?>? {
    val context = appContext.reactContext ?: return null
    if (!Geocoder.isPresent()) return null
    val geocoder = Geocoder(context, Locale.getDefault())
    val address = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        suspendCancellableCoroutine { cont ->
          geocoder.getFromLocation(lat, lng, 1, object : Geocoder.GeocodeListener {
            override fun onGeocode(addresses: MutableList<android.location.Address>) { cont.resume(addresses.firstOrNull()) }
            override fun onError(errorMessage: String?) { cont.resume(null) }
          })
        }
      } else {
        withContext(Dispatchers.IO) {
          @Suppress("DEPRECATION")
          geocoder.getFromLocation(lat, lng, 1)?.firstOrNull()
        }
      }
    } catch (e: Exception) {
      null // 沒有網路、Geocoder 服務不可用
    } ?: return null
    return mapOf(
      "subregion" to address.subAdminArea,
      "city" to (address.locality ?: address.subAdminArea ?: address.adminArea),
      "district" to address.subLocality,
      "region" to address.adminArea,
      "country" to address.countryName,
      "isoCountryCode" to address.countryCode,
    )
  }

  private fun vault() = Vault(appContext.reactContext ?: throw Exceptions.ReactContextLost())

  private fun presence(uri: Uri): String = try {
    val trash = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    val column = if (trash) MediaStore.MediaColumns.IS_TRASHED else MediaStore.MediaColumns._ID
    resolver.query(uri, arrayOf(column), null, null, null)?.use { c ->
      if (!c.moveToFirst()) "gone" else if (trash && c.getInt(0) == 1) "trashed" else "present"
    } ?: "unknown"
  } catch (e: Exception) {
    "unknown"
  }

  private fun querySize(uri: Uri): Double? = try {
    resolver.query(uri, arrayOf(MediaStore.MediaColumns.SIZE), null, null, null)?.use { c ->
      if (c.moveToFirst() && !c.isNull(0)) c.getLong(0).toDouble() else null
    }
  } catch (e: Exception) {
    null
  }
}
