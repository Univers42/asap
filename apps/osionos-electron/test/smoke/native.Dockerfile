# ASAP Local desktop smoke: Electron under Xvfb with the native backend, own network namespace.
# git: the files mode's Source Control steps; /usr/bin/git records each run's argv (git-argv-recorder.sh).
# OpenSSH: the machines mode runs private sshds beside the app, and the app dials them with /usr/bin/ssh.
FROM public.ecr.aws/docker/library/node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb xauth libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 libdrm2 libxkbcommon0 libatk-bridge2.0-0 libcups2 \
      libssl3 libldap-2.5-0 libxml2 libreadline8 liblz4-1 libzstd1 ca-certificates python3 make g++ iproute2 procps xdotool \
      openssh-server openssh-client git \
  && rm -rf /var/lib/apt/lists/*
COPY git-argv-recorder.sh /usr/local/share/git-argv-recorder.sh
RUN mv /usr/bin/git /usr/bin/git.real && install -m 755 /usr/local/share/git-argv-recorder.sh /usr/bin/git
