FROM ghcr.io/linuxserver/webtop:alpine-xfce

# Use Alpine's Python, independent of the Selkies environment.
RUN apk add --no-cache python3 py3-fastapi uvicorn scrot x11vnc xdotool
COPY pilot_api.py /opt/parallax/pilot_api.py
COPY run /etc/s6-overlay/s6-rc.d/svc-pilot/run
RUN cd /etc/s6-overlay/s6-rc.d/svc-pilot && \
    sed -i 's/\r$//' run && chmod 755 run && echo longrun > type && \
    mkdir -p dependencies.d && touch dependencies.d/init-services && \
    touch /etc/s6-overlay/user-bundles.d/user/contents.d/svc-pilot
EXPOSE 8000
