#!/usr/bin/env bash

#
# 2026/07/13
# install tokenswitch-client
#

[ -r /etc/profile ] && . /etc/profile || true

# println information
INFO() {
printf -- "\033[44;37m%s\033[0m " "[$(TZ=UTC-8 date "+%Y-%m-%d %H:%M:%S")]"
printf -- "%s" "$1"
printf "\n"
}

# println yellow color information
YELLOW() {
printf -- "\033[44;37m%s\033[0m " "[$(TZ=UTC-8 date "+%Y-%m-%d %H:%M:%S")]"
printf -- "\033[33m%s\033[0m" "$1"
printf "\n"
}

# println error information
ERROR() {
printf -- "\033[41;37m%s\033[0m " "[$(TZ=UTC-8 date "+%Y-%m-%d %H:%M:%S")]"
printf -- "%s" "$1"
printf "\n"
exit 1
}

# exec cmd and print error information
EXEC() {
local cmd="$1"
INFO "${cmd}"
eval ${cmd} 1> /dev/null
if [ $? -ne 0 ]; then
ERROR "Execution command (${cmd}) failed, please check it and try again."
fi
}

check_if_in_china() {

if ! hash ping || ! hash curl
then
echo "Install ping and curl first please" && exit 1
fi
! ping -c 3 -W 3 1.1.1.1 &> /dev/null && ! ping -c 3 -W 3 baidu.com &> /dev/null && echo "Network exception, unable to connect to Ethernet !!!" && exit 1
check_location_api_arr=("3.0.3.0" "3.0.2.1" "3.0.2.9")
for check_location_api in ${check_location_api_arr[*]}
do
location=$(timeout 3 curl -SsL ${check_location_api} | grep location)
[ ".${location}" = "." ] && continue
echo "${location}" | grep -E -v '香港|澳门|台湾' | grep '中国' &> /dev/null && echo "China" || echo "Other"
break
done

}

USAGE() {
YELLOW "Usage: printf '%s\\n' \"\${WEB_PASSWORD}\" | bash install-client.sh [Router_Url] [Owner_Email] --password-stdin [Client_Subdomain] [disableWebTerminal]"
YELLOW "       Legacy mode accepts the password as argument 3 but exposes it through process arguments and shell history."
YELLOW "       Client_Subdomain and disableWebTerminal are optional; disableWebTerminal disables the Client web terminal."
}

export GITHUB_PROXY="https://gh-proxy.org"
SERVER_RELEASE="latest" # __TOKENSWITCH_CLIENT_RELEASE__

disable_web_terminal() {
  local conf="${HOME}/.tokenswitch-client/server.json"
  [ -f "${conf}" ] || ERROR "server.json was not created"
  if grep -q 'enableWebTerminal' "${conf}"; then
    EXEC "sed -i 's/\"enableWebTerminal\"[[:space:]]*:[[:space:]]*true/\"enableWebTerminal\": false/g' ${conf}"
  else
    YELLOW "enableWebTerminal not found in server.json; skip disabling"
  fi
}

install_systemd_service() {
  command -v systemctl >/dev/null 2>&1 || return 1
  [ -d /run/systemd/system ] || return 1
  INFO "Installing systemd service for tokenswitch-client"
  local service_file="/etc/systemd/system/tokenswitch-client.service"
  local service_tmp
  service_tmp=$(mktemp) || ERROR "Unable to create systemd service temporary file"
  cat > "${service_tmp}" <<'EOF'
[Unit]
Description=tokenswitch-client
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=root
Environment=HOME=/root
WorkingDirectory=/root
ExecStart=/usr/local/bin/tokenswitch-client
Restart=no
EOF
  install -m 0644 "${service_tmp}" "${service_file}" \
    || { rm -f "${service_tmp}"; ERROR "Unable to install systemd service"; }
  rm -f "${service_tmp}"
  systemctl daemon-reload || ERROR "Unable to reload systemd"
  systemctl disable tokenswitch-client.service >/dev/null 2>&1 || true
  systemctl reset-failed tokenswitch-client.service >/dev/null 2>&1 || true
  systemctl start tokenswitch-client.service || ERROR "Unable to start tokenswitch-client"
  SERVICE_MANAGER="systemd"
  return 0
}

install_openrc_service() {
  command -v rc-service >/dev/null 2>&1 || return 1
  command -v rc-update >/dev/null 2>&1 || return 1
  [ -d /etc/init.d ] || return 1
  INFO "Installing OpenRC service for tokenswitch-client"
  local service_file="/etc/init.d/tokenswitch-client"
  local service_tmp
  service_tmp=$(mktemp) || ERROR "Unable to create OpenRC service temporary file"
  cat > "${service_tmp}" <<'EOF'
#!/sbin/openrc-run

name="tokenswitch-client"
description="tokenswitch-client"
command="/usr/local/bin/tokenswitch-client"
command_user="root:root"
directory="/root"
command_background=true
pidfile="/run/tokenswitch-client.pid"

depend() {
  need net
  after firewall
}
EOF
  install -m 0755 "${service_tmp}" "${service_file}" \
    || { rm -f "${service_tmp}"; ERROR "Unable to install OpenRC service"; }
  rm -f "${service_tmp}"
  rc-update del tokenswitch-client default >/dev/null 2>&1 || true
  rc-service tokenswitch-client start || ERROR "Unable to start tokenswitch-client OpenRC service"
  SERVICE_MANAGER="openrc"
  return 0
}

start_tokenswitch_client() {
  SERVICE_MANAGER="nohup"
  if install_systemd_service; then
    return 0
  fi
  if install_openrc_service; then
    return 0
  fi
  YELLOW "No supported service manager found; using nohup fallback"
  EXEC "nohup /usr/local/bin/${binary} </dev/null &> /dev/null &"
}

main() {

# check location
if [ -n "${TOKENSWITCH_CLIENT_PREPARED_BINARY:-}" ]; then
  countryCode="Prepared"
else
  countryCode=$(check_if_in_china)
fi
[ ".${countryCode}" = "." ] && ERROR "Get country location fail ..."
INFO "Location: ${countryCode}"

# environment
case "$(uname -m)" in
  x86_64|amd64)
    asset="tokenswitch-client-linux-amd64"
    ;;
  aarch64|arm64)
    asset="tokenswitch-client-linux-arm64"
    ;;
  *)
    ERROR "Unsupported CPU architecture: $(uname -m). Supported: x86_64/amd64 and aarch64/arm64."
    ;;
esac
releaseBase="https://github.com/Xiechengqi/tokenswitch-client/releases/download/${SERVER_RELEASE}"
downloadUrl="${releaseBase}/${asset}"
checksumUrl="${releaseBase}/${asset}.sha256"
if [ "${countryCode}" = "China" ]; then
  downloadUrl="${GITHUB_PROXY}/${downloadUrl}"
  checksumUrl="${GITHUB_PROXY}/${checksumUrl}"
fi
binary="tokenswitch-client"

# check process (exact name; avoid matching this script's own argv/cmdline)
if { command -v pgrep >/dev/null 2>&1 && pgrep -x "${binary}" >/dev/null 2>&1; } \
  || { command -v pidof >/dev/null 2>&1 && pidof "${binary}" >/dev/null 2>&1; }
then
[ -z "${TOKENSWITCH_CLIENT_PREPARED_BINARY:-}" ] || ERROR "tokenswitch-client is already running; allocation must be rechecked"
YELLOW "${binary} is running, exit installing ..."
command -v pgrep >/dev/null 2>&1 && pgrep -ax "${binary}" 2>/dev/null || ps -ef | grep "[c]c-switch-server" || true
exit 0
fi

ROUTER=${1} && [ ".${ROUTER}" = "." ] && USAGE && exit 1
ROUTER=$(echo ${ROUTER} | sed 's/\/$//')
echo ${ROUTER} | grep -E '^https://|^http://' &> /dev/null || ERROR "ROUTER must be like https://xxx or http://xxx"
OWNER=${2} && [ ".${OWNER}" = "." ] && USAGE && exit 1
PASSWORD_ARG=${3} && [ ".${PASSWORD_ARG}" = "." ] && USAGE && exit 1
PASSWORD_STDIN=0
if [ "${PASSWORD_ARG}" = "--password-stdin" ]; then
  PASSWORD_STDIN=1
  IFS= read -r PASSWORD || ERROR "Unable to read Client Web password from stdin"
else
  PASSWORD="${PASSWORD_ARG}"
fi
[ ".${PASSWORD}" = "." ] && ERROR "Client Web password must not be empty"

CLIENT_SUBDOMAIN=""
DISABLE_WEB_TERMINAL=0
shift 3 || true
for arg in "$@"; do
  if [ "${arg}" = "disableWebTerminal" ]; then
    DISABLE_WEB_TERMINAL=1
  elif [ ".${CLIENT_SUBDOMAIN}" = "." ]; then
    CLIENT_SUBDOMAIN="${arg}"
  else
    ERROR "Unknown argument: ${arg}"
  fi
done
if [ ".${CLIENT_SUBDOMAIN}" != "." ]; then
  echo "${CLIENT_SUBDOMAIN}" | grep -E '^[a-z0-9][a-z0-9-]{0,62}$' &> /dev/null \
    || ERROR "Client subdomain must be lowercase letters, digits, and hyphens"
fi

mkdir -p /usr/local/bin

# Download and verify a staged binary before replacing the installed file.
command -v sha256sum >/dev/null 2>&1 || ERROR "sha256sum is required to verify tokenswitch-client"
download_dir=$(mktemp -d) || ERROR "Unable to create download temporary directory"
cleanup_download() {
  rm -rf "${download_dir}"
}
trap cleanup_download EXIT
if [ -n "${TOKENSWITCH_CLIENT_PREPARED_BINARY:-}" ]; then
  [ -f "${TOKENSWITCH_CLIENT_PREPARED_BINARY}" ] && [ ! -L "${TOKENSWITCH_CLIENT_PREPARED_BINARY}" ] \
    || ERROR "Prepared tokenswitch-client binary is missing"
  expected_checksum="${TOKENSWITCH_CLIENT_EXPECTED_SHA256:-}"
  printf '%s\n' "${expected_checksum}" | grep -E '^[0-9a-f]{64}$' >/dev/null \
    || ERROR "Prepared binary requires an expected checksum"
  printf '%s\n' "${TOKENSWITCH_CLIENT_EXPECTED_COMMIT:-}" | grep -E '^[0-9a-f]{40}$' >/dev/null \
    || ERROR "Prepared binary requires a complete expected commit"
  cp "${TOKENSWITCH_CLIENT_PREPARED_BINARY}" "${download_dir}/${asset}" \
    || ERROR "Unable to stage prepared binary"
else
INFO "Downloading tokenswitch-client release ${SERVER_RELEASE} (${asset})"
curl --fail --show-error --silent --location "${downloadUrl}" -o "${download_dir}/${asset}" \
  || ERROR "Unable to download tokenswitch-client release ${SERVER_RELEASE}"
curl --fail --show-error --silent --location "${checksumUrl}" -o "${download_dir}/${asset}.sha256" \
  || ERROR "Unable to download checksum for tokenswitch-client release ${SERVER_RELEASE}"
expected_checksum=$(awk '
  NF { checksum=tolower($1); lines++ }
  END {
    if (lines != 1) exit 1
    print checksum
  }
' "${download_dir}/${asset}.sha256") \
  || ERROR "tokenswitch-client checksum file must contain exactly one digest"
printf '%s\n' "${expected_checksum}" | grep -E '^[0-9a-f]{64}$' >/dev/null \
  || ERROR "tokenswitch-client checksum file contains an invalid digest"
fi
actual_checksum_output=$(sha256sum "${download_dir}/${asset}") \
  || ERROR "Unable to calculate tokenswitch-client checksum"
actual_checksum=$(printf '%s\n' "${actual_checksum_output}" | awk '{print tolower($1)}')
[ "${actual_checksum}" = "${expected_checksum}" ] \
  || ERROR "tokenswitch-client checksum verification failed"
chmod +x "${download_dir}/${asset}" || ERROR "Unable to mark staged tokenswitch-client executable"
"${download_dir}/${asset}" -V >/dev/null \
  || ERROR "Staged tokenswitch-client binary failed its version sanity check"

if [ "${SERVER_RELEASE}" != "latest" ] || [ -n "${TOKENSWITCH_CLIENT_EXPECTED_COMMIT:-}" ]; then
  version_json=$("${download_dir}/${asset}" version --json 2>/dev/null) \
    || ERROR "Unable to read staged tokenswitch-client build metadata"
  actual_name=$(printf '%s\n' "${version_json}" | awk -F '"' '/^[[:space:]]*"name"[[:space:]]*:/ { value=$4; count++ } END { if(count!=1) exit 1; print value }') \
    || ERROR "Staged binary has no unique product name"
  [ "${actual_name}" = "tokenswitch-client" ] || ERROR "Staged binary is not tokenswitch-client"
  actual_target=$(printf '%s\n' "${version_json}" | awk -F '"' '/^[[:space:]]*"target"[[:space:]]*:/ { value=$4; count++ } END { if(count!=1) exit 1; print value }') \
    || ERROR "Staged binary has no unique build target"
  case "${asset}:${actual_target}" in
    tokenswitch-client-linux-amd64:x86_64-*linux*|tokenswitch-client-linux-arm64:aarch64-*linux*) ;;
    *) ERROR "Staged binary target does not match the Host architecture" ;;
  esac
  actual_commit=$(printf '%s\n' "${version_json}" | awk -F '"' '
    /^[[:space:]]*"commitId"[[:space:]]*:/ {
      commit=tolower($4)
      matches++
    }
    END {
      if (matches != 1) exit 1
      print commit
    }
  ') || ERROR "Staged tokenswitch-client build metadata has no unique commitId"
  printf '%s\n' "${actual_commit}" | grep -E '^[0-9a-f]{7,40}$' >/dev/null \
    || ERROR "Staged tokenswitch-client build metadata contains an invalid commitId"
  expected_commit="${TOKENSWITCH_CLIENT_EXPECTED_COMMIT:-${SERVER_RELEASE}}"
  case "${actual_commit}" in
    "${expected_commit}"*) ;;
    *) ERROR "Staged tokenswitch-client commit (${actual_commit:-unknown}) does not match release ${SERVER_RELEASE}" ;;
  esac
fi

installed_stage=$(mktemp "/usr/local/bin/.tokenswitch-client.XXXXXX") || ERROR "Unable to stage installed binary"
install -m 0755 "${download_dir}/${asset}" "${installed_stage}" \
  && mv -f "${installed_stage}" "/usr/local/bin/${binary}" \
  || { rm -f "${installed_stage}"; ERROR "Unable to install tokenswitch-client"; }
cleanup_download
trap - EXIT
EXEC "${binary} -V" && ${binary} -V

# start
INFO "Client Owner Email: ${OWNER}"
INFO "Client Web Password: configured"
INFO "Client Register To Router: ${ROUTER}"
[ ".${CLIENT_SUBDOMAIN}" != "." ] && INFO "Client Subdomain: ${CLIENT_SUBDOMAIN}"
[ "${DISABLE_WEB_TERMINAL}" -eq 1 ] && INFO "Web Terminal: disabled"
if [ -z "${TOKENSWITCH_CLIENT_PREPARED_BINARY:-}" ]; then
  YELLOW "Starting the installation in 3 seconds ..." && EXEC "sleep 3"
fi

cd $HOME &> /dev/null && ls .tokenswitch-client &> /dev/null && INFO "Backup old local data ..." && EXEC "mv -v .tokenswitch-client .tokenswitch-client.bak.$(date +%s)"
INIT_ARGS=(init --router-url "${ROUTER}" --owner-email "${OWNER}")
[ ".${CLIENT_SUBDOMAIN}" != "." ] && INIT_ARGS+=(--client-subdomain "${CLIENT_SUBDOMAIN}")
if [ "${PASSWORD_STDIN}" -eq 1 ]; then
  printf '%s\n' "${PASSWORD}" | /usr/local/bin/${binary} "${INIT_ARGS[@]}" --password-stdin \
    || ERROR "tokenswitch-client init failed"
else
  /usr/local/bin/${binary} "${INIT_ARGS[@]}" --password "${PASSWORD}" \
    || ERROR "tokenswitch-client init failed"
fi
unset PASSWORD PASSWORD_ARG
[ "${DISABLE_WEB_TERMINAL}" -eq 1 ] && disable_web_terminal
start_tokenswitch_client
INFO "Client process manager: ${SERVICE_MANAGER} (manual restart policy)"
SUBDOMAIN=$(grep tunnelSubdomain $HOME/.tokenswitch-client/server.json  | awk -F '"' '{print $(NF-1)}')
SUBDOMAIN_URL=$(echo ${ROUTER} | sed "s/:\/\//:\/\/${SUBDOMAIN}\./")

# info
YELLOW "Please visit ${SUBDOMAIN_URL} with the browser ..."
YELLOW "Web Password: configured during setup (not displayed)"

}

main "$@"
