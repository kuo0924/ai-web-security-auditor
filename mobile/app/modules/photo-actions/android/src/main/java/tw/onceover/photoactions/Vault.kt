package tw.onceover.photoactions

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

class VaultException(code: String, message: String, cause: Throwable? = null) : CodedException(code, message, cause)

/**
 * 上鎖相簿的檔案操作（architecture §4.2）。原則：任何一步失敗都不能弄丟照片。
 * - 搬進來：複製 → 寫到磁碟 → 重新讀一次比對 sha256。原檔由呼叫端在這之後才請系統刪除。
 * - 搬回去：寫進相簿（IS_PENDING）→ 重新讀一次比對 sha256 → 才公開。複本由呼叫端在這之後才刪。
 */
@RequiresApi(Build.VERSION_CODES.R)
class Vault(private val context: Context) {
  private val resolver get() = context.contentResolver
  private val dir get() = File(context.filesDir, "vault").apply { mkdirs() }

  val baseUri: String get() = Uri.fromFile(dir).toString()

  /** 只接受單純的檔名，不能跑出 vault 資料夾 */
  private fun file(name: String): File {
    if (!NAME.matches(name)) throw VaultException("ERR_VAULT_NAME", "Bad vault file name")
    return File(dir, name)
  }

  fun exists(name: String): Boolean = file(name).let { it.isFile && it.length() > 0 }

  fun remove(name: String): Boolean = file(name).let { !it.exists() || it.delete() }

  fun copyIn(uriString: String, name: String): Map<String, Any?> {
    val uri = Uri.parse(uriString)
    val target = file(name)
    // 不可以蓋掉已經在裡面的檔案：那可能是某張照片唯一的一份
    if (target.exists()) throw VaultException("ERR_VAULT_EXISTS", "Vault file already exists")
    val columns = arrayOf(
      MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.MIME_TYPE,
      MediaStore.MediaColumns.DATE_TAKEN, MediaStore.MediaColumns.DATE_MODIFIED,
    )
    val info = resolver.query(uri, columns, null, null, null)?.use { c ->
      if (!c.moveToFirst()) null
      else listOf(c.getString(0), c.getString(1), c.getString(2), if (c.isNull(3)) null else c.getLong(3), if (c.isNull(4)) null else c.getLong(4))
    } ?: throw VaultException("ERR_VAULT_SOURCE", "Photo not found")

    try {
      // setRequireOriginal：沒有它，系統給的檔案會被抹掉 GPS，搬進來再搬回去就永遠少了拍攝地點。
      // 沒有權限時會丟例外，這張就不搬，原檔不動。
      val pfd = resolver.openFileDescriptor(MediaStore.setRequireOriginal(uri), "r")
        ?: throw VaultException("ERR_VAULT_SOURCE", "Cannot open photo")
      val sha: String
      val copied: Long
      val expected = pfd.statSize
      if (expected >= 0 && context.filesDir.usableSpace < expected + SPARE_BYTES) {
        pfd.close()
        throw VaultException("ERR_NO_SPACE", "Not enough free space")
      }
      ParcelFileDescriptor.AutoCloseInputStream(pfd).use { input ->
        FileOutputStream(target).use { out ->
          val r = pump(input, out)
          out.fd.sync()
          sha = r.first
          copied = r.second
        }
      }
      if (copied == 0L || (expected >= 0 && copied != expected)) throw VaultException("ERR_VAULT_VERIFY", "Copied $copied of $expected bytes")
      if (FileInputStream(target).use { pump(it, null) }.first != sha) throw VaultException("ERR_VAULT_VERIFY", "Copy does not match the original")
      // 修改時間留在檔案上，搬回相簿時要用（截圖沒有 EXIF，相簿靠它排序）
      (info[4] as Long?)?.let { target.setLastModified(it * 1000) }
      return mapOf(
        "displayName" to info[0], "relativePath" to info[1], "mimeType" to info[2], "dateTaken" to (info[3] as Long?)?.toDouble(),
        "byteSize" to copied.toDouble(), "sha256" to sha,
      )
    } catch (e: Exception) {
      target.delete() // 這個檔案是這次才建立的，原檔還沒動
      throw e as? CodedException ?: VaultException("ERR_VAULT_COPY", e.message ?: "Copy failed", e)
    }
  }

  /** 寫回相簿，回傳新的 content:// 網址 */
  fun restore(name: String, sha256: String, mediaType: String, displayName: String?, relativePath: String?, mimeType: String?, dateTaken: Long?): String {
    val source = file(name)
    if (!source.isFile) throw VaultException("ERR_VAULT_MISSING", "Vault file is missing")
    val collection =
      if (mediaType == "video") MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
      else MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, displayName ?: name)
      if (mimeType != null) put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
      if (dateTaken != null) put(MediaStore.MediaColumns.DATE_TAKEN, dateTaken)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    // 系統只准把照片放在 DCIM／Pictures、影片放在 DCIM／Movies／Pictures；原本在別的地方（例如 Download）就放 Pictures/Onceover
    val item = insertInto(collection, values, relativePath) ?: insertInto(collection, values, "Pictures/Onceover/")
      ?: throw VaultException("ERR_VAULT_RESTORE", "Cannot create photo in library")
    try {
      val pfd = resolver.openFileDescriptor(item, "rw") ?: throw VaultException("ERR_VAULT_RESTORE", "Cannot write photo")
      ParcelFileDescriptor.AutoCloseOutputStream(pfd).use { out ->
        FileInputStream(source).use { pump(it, out) }
        out.fd.sync()
      }
      val written = resolver.openInputStream(item)?.use { pump(it, null).first }
      if (written != sha256) throw VaultException("ERR_VAULT_VERIFY", "Restored photo does not match")
      restoreModifiedTime(item, source.lastModified())
      val published = resolver.update(item, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
      if (published != 1) throw VaultException("ERR_VAULT_RESTORE", "Cannot publish photo")
    } catch (e: Exception) {
      try { resolver.delete(item, null, null) } catch (_: Exception) { } // 只刪剛剛自己建立的半成品；複本還在
      throw e as? CodedException ?: VaultException("ERR_VAULT_RESTORE", e.message ?: "Restore failed", e)
    }
    return ContentUris.withAppendedId(
      if (mediaType == "video") MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
      ContentUris.parseId(item),
    ).toString()
  }

  private fun insertInto(collection: Uri, values: ContentValues, path: String?): Uri? {
    if (path.isNullOrEmpty()) return null
    return try {
      resolver.insert(collection, ContentValues(values).apply { put(MediaStore.MediaColumns.RELATIVE_PATH, path) })
    } catch (e: IllegalArgumentException) {
      null
    } catch (e: IllegalStateException) {
      null
    }
  }

  private fun restoreModifiedTime(item: Uri, time: Long) {
    if (time <= 0) return
    try {
      @Suppress("DEPRECATION")
      resolver.query(item, arrayOf(MediaStore.MediaColumns.DATA), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0)?.let { File(it).setLastModified(time) }
      }
    } catch (_: Exception) { } // 只影響排序，不影響照片本身
  }

  private fun pump(input: InputStream, out: OutputStream?): Pair<String, Long> {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(256 * 1024) // 串流處理，大影片不會佔滿記憶體
    var total = 0L
    while (true) {
      val n = input.read(buffer)
      if (n < 0) break
      digest.update(buffer, 0, n)
      out?.write(buffer, 0, n)
      total += n
    }
    return digest.digest().joinToString("") { "%02x".format(it) } to total
  }

  companion object {
    private val NAME = Regex("[A-Za-z0-9-]{8,64}\\.[A-Za-z0-9]{1,8}")
    private const val SPARE_BYTES = 200L * 1024 * 1024
  }
}
