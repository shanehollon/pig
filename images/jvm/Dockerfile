FROM node:24.21.0-bookworm-slim AS node
FROM eclipse-temurin:25-jdk-noble AS jdk25
FROM eclipse-temurin:17-jdk-noble

COPY --from=node /usr/local/ /usr/local/
COPY --from=jdk25 /opt/java/openjdk/ /usr/lib/jvm/temurin-25-jdk/

ENV DEBIAN_FRONTEND=noninteractive
ENV JAVA_HOME=/opt/java/openjdk
ENV PI_CODING_AGENT_DIR=/opt/pig/pi-agent
ENV PATH=/usr/local/bin:/opt/java/openjdk/bin:${PATH}

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        build-essential \
        ca-certificates \
        curl \
        fd-find \
        file \
        git \
        jq \
        openssh-client \
        patch \
        procps \
        python3 \
        ripgrep \
        sqlite3 \
        tar \
        unzip \
        zip \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /usr/lib/jvm \
    && ln -s /opt/java/openjdk /usr/lib/jvm/temurin-17-jdk \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd

# Fallback for hosts without Pi. Pig passes the host version when there is one.
ARG PI_VERSION=latest
RUN npm install --global "@earendil-works/pi-coding-agent@${PI_VERSION}" \
    && mkdir -p "${PI_CODING_AGENT_DIR}" \
    && chmod -R a+rX /opt/pig

RUN mkdir -p /workspace /pig/gradle /pig/sessions \
    && java -version \
    && /usr/lib/jvm/temurin-25-jdk/bin/java -version \
    && node --version \
    && pi --version

WORKDIR /workspace
