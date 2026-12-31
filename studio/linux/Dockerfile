# A Linux studio as a container.
#   npm run pack:agent -w desktop
#   docker build -f studio/linux/Dockerfile --build-arg DAW=lmms -t syncdaw-studio-lmms .
ARG BASE=ubuntu:24.04
FROM $BASE
ARG DAW=lmms
ARG INSTALLER_URL=
COPY studio/linux /tmp/setup
COPY desktop/release/studio-agent.tgz /tmp/studio-agent.tgz
RUN INSTALLER_URL="$INSTALLER_URL" bash /tmp/setup/setup.sh "$DAW" /tmp/studio-agent.tgz && rm -rf /tmp/setup /tmp/studio-agent.tgz
USER studio
WORKDIR /home/studio
CMD ["/opt/syncdaw/start.sh"]
