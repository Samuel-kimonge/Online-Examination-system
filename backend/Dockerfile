FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates cmake g++ git libcpp-httplib-dev libssl-dev make nlohmann-json3-dev && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY CMakeLists.txt ./
COPY src ./src
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build --parallel

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libcpp-httplib-dev libssl3 && \
    rm -rf /var/lib/apt/lists/* && useradd --system --uid 10001 app
COPY --from=build /src/build/examos-api /usr/local/bin/examos-api
USER app
EXPOSE 8080
CMD ["/usr/local/bin/examos-api"]