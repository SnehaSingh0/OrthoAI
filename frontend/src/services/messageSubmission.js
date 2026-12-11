export function acquireSubmissionLock(lockRef) {
  if (lockRef.current) {
    return false
  }

  lockRef.current = true
  return true
}

export function releaseSubmissionLock(lockRef) {
  lockRef.current = false
}

export async function sendMessageWithAcceptance({
  onSendMessage,
  message,
  attachments,
  onAccepted,
}) {
  let accepted = false
  const markAccepted = () => {
    if (accepted) {
      return
    }

    accepted = true
    onAccepted()
  }

  const succeeded = await onSendMessage(message, attachments, markAccepted)
  if (succeeded !== false) {
    markAccepted()
    return true
  }

  return false
}
