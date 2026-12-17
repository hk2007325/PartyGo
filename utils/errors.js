function fail(code, message) {
  const error = new Error(message)
  error.code = code
  throw error
}

function messageOf(error) {
  return error && error.code && error.message ? error.message : '操作失败，请稍后重试'
}

module.exports = { fail, messageOf }
