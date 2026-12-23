#!/usr/bin/env bash
# Linux + Bash + Docker. One invocation creates at most one detached container.
set -Eeuo pipefail
umask 077
fail() { printf 'STOP %s\n' "$*" >&2; exit 2; }
usage() {
  cat <<'USAGE'
bash launch.sh --name NAME --attempt ID --image LOCAL_IMAGE --root PROJECT \
  --node N --nodes NN --devices 0,1,... [--master HOST --port PORT] \
  [--cann DIR] [--data DIR]... [--rootinfo FILE] [--hccn FILE] [--smi FILE] \
  [--reference-privileged] [--dry-run] -- /bin/bash /absolute/path/to/entry.sh [args...]
The application runs in the foreground inside the detached container. Bind paths
are absolute host paths. --data is read-only. --reference-privileged exposes all
host devices and /usr/local/sbin. Use only when explicitly authorized.
USAGE
}
name= attempt= image= root= node= nodes= ids= master= port= cann= info= hccn= smi=
preview=0
compat=0
data=()
while (($#)); do
  case "$1" in
    --) shift; break ;;
    --help|-h) usage; exit 0 ;;
    --dry-run) preview=1; shift; continue ;;
    --reference-privileged) compat=1; shift; continue ;;
  esac
  (($# >= 2)) || fail "missing value for $1"
  case "$1" in
    --name) name=$2 ;; --attempt) attempt=$2 ;; --image) image=$2 ;;
    --root) root=$2 ;; --node) node=$2 ;; --nodes) nodes=$2 ;;
    --devices) ids=$2 ;; --master) master=$2 ;; --port) port=$2 ;;
    --cann) cann=$2 ;; --data) data+=("$2") ;; --rootinfo) info=$2 ;;
    --hccn) hccn=$2 ;; --smi) smi=$2 ;; *) fail "unexpected flag $1" ;;
  esac
  shift 2
done
(($#)) || fail 'supply the foreground command after --'
[[ "$1" == /* ]] || fail 'use an absolute executable path inside the container'
valid_path() {
  case "$1" in
    /|*/../*|*/..|*/./*|*/.|*//*|*,*|*$'\n'*|*$'\r'*) fail "invalid bind path" ;;
    /*) ;;
    *) fail "expected an absolute bind path" ;;
  esac
}
label='^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$'
number='^(0|[1-9][0-9]{0,4})$'
[[ $name =~ $label && $attempt =~ $label ]] || fail 'invalid name or attempt'
[[ $image =~ ^[[:alnum:]][[:alnum:]_.@:/-]*$ ]] || fail 'invalid local image reference'
[[ $node =~ $number && $nodes =~ $number ]] && ((node < nodes)) || fail 'invalid node index/count'
if ((nodes>1)) || [[ -n $master || -n $port ]]; then
  [[ $master =~ ^[[:alnum:]][[:alnum:]._-]*$ && $port =~ $number ]] && ((port > 0 && port <= 65535)) || fail 'set master host and port'
fi
valid_path "$root"
[[ $ids =~ ^[0-9]+(,[0-9]+)*$ ]] || fail 'devices must be comma-separated physical IDs'
IFS=, read -r -a physical <<< "$ids"
previous=
count=0
logical=
devices=()
for id in "${physical[@]}"; do
  [[ $id =~ $number ]] || fail 'noncanonical or duplicate device ID'
  [[ -z ${previous:-} ]] || ((id>previous)) || fail 'use ascending device IDs'
  previous=$id
  logical+="${logical:+,}$count"
  count=$((count+1))
  devices+=("/dev/davinci$id")
done
container="$name-$attempt-n$node"
run="$root/launches/$container"
args=(docker run --detach --pull=never --runtime=runc --restart=no --name "$container"
  --network host --ulimit memlock=-1:-1 --workdir "$root"
  --mount "type=bind,src=$root,dst=$root" --mount type=bind,src=/dev/shm,dst=/dev/shm
  --env "NODE_RANK=$node" --env "NNODES=$nodes" --env "NPROC_PER_NODE=${#physical[@]}"
  --env "RUN_DIR=$run" --env "ASCEND_VISIBLE_DEVICES=$ids"
  --env "ASCEND_RT_VISIBLE_DEVICES=$logical")
if [[ -n $master ]]; then args+=(--env "MASTER_ADDR=$master" --env "MASTER_PORT=$port"); fi
for dev in /dev/davinci_manager /dev/hisi_hdc /dev/devmm_svm "${devices[@]}"; do
  args+=(--device "$dev:$dev:rwm")
done
bind_ro() {
  valid_path "$1"
  args+=(--mount "type=bind,src=$1,dst=${2:-$1},readonly")
}
bind_ro /usr/local/Ascend/driver
bind_ro /usr/local/Ascend/firmware
if [[ -d /usr/local/dcmi ]]; then bind_ro /usr/local/dcmi; fi
if ((compat)); then
  [[ $ids == "$logical" ]] || fail 'privileged reference template requires a full zero-based node'
  args+=(--privileged)
  bind_ro /usr/local/sbin
fi
if [[ -z $smi ]]; then smi=$(type -P npu-smi || printf %s /usr/local/sbin/npu-smi); fi
valid_path "$smi"
if [[ -L $smi ]]; then smi=$(readlink -f "$smi"); fi
bind_ro "$smi" /usr/local/sbin/npu-smi
bind_ro "$smi" /opt/ascend-host/bin/npu-smi
if [[ -n $cann ]]; then bind_ro "$cann"; args+=(--env "HOST_CANN_ROOT=$cann"); fi
if [[ -n $info ]]; then bind_ro "$info" /etc/hccl_rootinfo.json; fi
if [[ -n $hccn ]]; then bind_ro "$hccn" /etc/hccn.conf; fi
for dir in ${data[@]+"${data[@]}"}; do bind_ro "$dir"; done
args+=(--entrypoint /bin/bash "$image" -c '
  export PATH="/opt/ascend-host/bin:$PATH"
  export LD_LIBRARY_PATH="/usr/local/dcmi/lib64:/usr/local/Ascend/driver/lib64/common:/usr/local/Ascend/driver/lib64/driver${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  exec "$@"
' ascend-entry "$@")
if ((preview)); then printf '%q ' "${args[@]}"; printf '\n'; exit 0; fi
mkdir -p "$root/launches"
mkdir "$run" || fail "existing submission or unwritable $run, no new launch"
date -u +%FT%TZ > "$run/submitted.utc"
printf 'container=%s\nnode=%s\nimage=%s\nphysical=%s\nlogical=%s\n' "$container" "$node" "$image" "$ids" "$logical" > "$run/submission.txt"
rc=0
"${args[@]}" > "$run/container.id" 2> "$run/docker.stderr" || rc=$?
printf '%s\n' "$rc" > "$run/docker.rc"
cat "$run/docker.stderr" >&2
if ((rc)); then printf 'Submission failed. Logs in %s\n' "$run" >&2; exit "$rc"; fi
printf 'SUBMITTED %s %s\n' "$container" "$(cat "$run/container.id")"
printf 'docker logs --tail 100 %s\n' "$container"
