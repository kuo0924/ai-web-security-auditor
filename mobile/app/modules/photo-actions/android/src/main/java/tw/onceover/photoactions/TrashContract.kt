package tw.onceover.photoactions

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult.Companion.ACTION_INTENT_SENDER_REQUEST
import androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult.Companion.EXTRA_INTENT_SENDER_REQUEST
import androidx.annotation.RequiresApi
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import java.io.Serializable

/** 傳字串而不是 Uri：輸入要能 Serializable。 */
data class TrashInput(val uris: List<String>, val action: Action) : Serializable {
  enum class Action { TRASH, DELETE }
}

/**
 * 系統跳一次確認，使用者允許後處理整批。
 * TRASH：進系統垃圾桶（30 天後自動清除）。DELETE：永久刪除，只用在「照片已經複製進上鎖相簿、而且比對過」之後。
 */
class TrashContract(private val resolver: () -> ContentResolver) : AppContextActivityResultContract<TrashInput, Boolean> {
  @RequiresApi(Build.VERSION_CODES.R)
  override fun createIntent(context: Context, input: TrashInput): Intent {
    val uris = input.uris.map(Uri::parse)
    val request = when (input.action) {
      TrashInput.Action.TRASH -> MediaStore.createTrashRequest(resolver(), uris, true)
      TrashInput.Action.DELETE -> MediaStore.createDeleteRequest(resolver(), uris)
    }
    val senderRequest = IntentSenderRequest.Builder(request.intentSender).build()
    return Intent(ACTION_INTENT_SENDER_REQUEST).putExtra(EXTRA_INTENT_SENDER_REQUEST, senderRequest)
  }

  override fun parseResult(input: TrashInput, resultCode: Int, intent: Intent?): Boolean =
    resultCode == Activity.RESULT_OK
}
