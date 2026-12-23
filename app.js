const $ = id => document.getElementById(id);

const STUDS_PER_NM = 3307.14286;
const FEET_PER_STUD = 1.8372;
const GAME_KNOT_CONVERSION = 0.592172785;

const FLIGHTS_URL = "https://web-socket-nm20.onrender.com/flights";
const POLL_INTERVAL = 1100;

let aircraft = {};
let selectedAircraft = null;
let stations = [];
let vorStation = null;
let dmeStation = null;
let obs = 0;
let hsiObs = 0;

let previousAltitude = null;
let previousAltitudeTime = null;
let verticalSpeed = 0;

let previousDmeDistance = null;
let previousDmeTime = null;
let dmeSpeed = null;

let pollingInProgress = false;

const SVG_NS = "http://www.w3.org/2000/svg";

function svgElement(tag, attributes = {}) {
    const element = document.createElementNS(SVG_NS, tag);

    for (const [key, value] of Object.entries(attributes)) {
        element.setAttribute(key, value);
    }

    return element;
}

function polarPoint(cx, cy, radius, angle) {
    const radians = angle * Math.PI / 180;

    return {
        x: cx + Math.sin(radians) * radius,
        y: cy - Math.cos(radians) * radius
    };
}

function normalizeAngle(angle) {
    return ((angle % 360) + 360) % 360;
}

function signedAngle(angle) {
    return ((angle + 540) % 360) - 180;
}

function formatNumber(value, decimals = 0) {
    return Number.isFinite(value)
        ? value.toFixed(decimals)
        : "---";
}

function createCompass(elementId, cx, cy, radius, labelRadius) {
    const element = $(elementId);
    if (!element) return;

    element.innerHTML = "";

    for (let angle = 0; angle < 360; angle += 10) {
        const major = angle % 30 === 0;

        const outer = polarPoint(cx, cy, radius, angle);
        const inner = polarPoint(
            cx, cy, radius - (major ? 12 : 6), angle
        );

        element.appendChild(svgElement("line", {
            x1: outer.x,
            y1: outer.y,
            x2: inner.x,
            y2: inner.y,
            class: "gauge-tick"
        }));

        if (major) {
            const p = polarPoint(cx, cy, labelRadius, angle);

            const labels = {
                0: "N",
                90: "E",
                180: "S",
                270: "W"
            };

            const text = svgElement("text", {
                x: p.x,
                y: p.y,
                class: "gauge-label"
            });

            text.textContent =
                labels[angle] ?? String(angle / 10);

            element.appendChild(text);
        }
    }
}

function createTicks(elementId, cx, cy, radius, count, labelEvery = 0) {
    const element = $(elementId);
    if (!element) return;

    element.innerHTML = "";

    for (let i = 0; i < count; i++) {
        const angle = i * 360 / count;

        const outer = polarPoint(cx, cy, radius, angle);
        const inner = polarPoint(cx, cy, radius - 10, angle);

        element.appendChild(svgElement("line", {
            x1: outer.x,
            y1: outer.y,
            x2: inner.x,
            y2: inner.y,
            class: "gauge-tick"
        }));

        if (labelEvery && i % labelEvery === 0) {
            const p = polarPoint(cx, cy, radius - 23, angle);

            const text = svgElement("text", {
                x: p.x,
                y: p.y,
                class: "gauge-label"
            });

            text.textContent = i;
            element.appendChild(text);
        }
    }
}

function initializeInstruments() {
    createCompass("headingCard", 110, 110, 88, 67);
    createCompass("rmiCompass", 110, 110, 88, 67);
    createCompass("hsiCard", 150, 150, 125, 94);

    createTicks("airspeedTicks", 110, 110, 91, 20, 2);
    createTicks("altimeterTicks", 110, 110, 91, 36, 3);
    createTicks("vsTicks", 110, 110, 91, 20, 2);
    createTicks("cdiTicks", 110, 110, 85, 11);

    $("obsInput").addEventListener("input", event => {
        const value = Number(event.target.value);

        if (!Number.isFinite(value)) return;

        obs = normalizeAngle(value);
        updateNavigation();
    });

    $("hsiObsInput").addEventListener("input", event => {
        const value = Number(event.target.value);

        if (!Number.isFinite(value)) return;

        hsiObs = normalizeAngle(value);
        updateNavigation();
    });

    $("qnhInput").addEventListener("input", updateFlightInstruments);

    $("tuneVor").addEventListener("click", tuneVor);

    $("vorStationSelect").addEventListener("change", () => {
        const ident = $("vorStationSelect").value;
    
        const station = stations.find(
            item => item.ident === ident
        );
    
        if (station) {
            selectVorStation(station);
        }
    });

    $("selectAircraft").addEventListener("click", selectAircraftFromInput);

    $("aircraftSearch").addEventListener("keydown", event => {
        if (event.key === "Enter") {
            selectAircraftFromInput();
        }
    });

    $("dmeStation").addEventListener("change", () => {
        const ident = $("dmeStation").value;

        dmeStation = stations.find(
            station => station.ident === ident && station.dme
        ) || null;

        resetDme();
        updateDme();
    });
}

function loadStations() {
    fetch("./stations.json")
        .then(response => {
            if (!response.ok) {
                throw new Error("Could not load stations.json");
            }

            return response.json();
        })
        .then(result => {
            stations = Array.isArray(result.stations)
                ? result.stations
                : [];

            populateVorStations();
            populateDmeStations();
        })
        .catch(error => {
            console.error("Station loading error:", error);
        });
}

function populateVorStations() {
    const select = $("vorStationSelect");

    select.innerHTML = '<option value="">SELECT VOR</option>';

    for (const station of stations) {
        if (station.frequency === null ||
            station.frequency === undefined) continue;

        const option = document.createElement("option");

        option.value = station.ident;
        option.textContent =
            `${station.name} (${station.ident}) - ${station.frequency} MHz`;

        select.appendChild(option);
    }
}

function populateDmeStations() {
    const select = $("dmeStation");

    select.innerHTML = '<option value="">SELECT DME</option>';

    for (const station of stations) {
        if (!station.dme) continue;

        const option = document.createElement("option");
        option.value = station.ident;
        option.textContent =
            `${station.name} (${station.ident})`;

        select.appendChild(option);
    }
}

function selectVorStation(station) {
    vorStation = station;

    $("vorStationSelect").value = station.ident;
    $("vorFrequency").value = station.frequency;

    $("vorIdent").textContent = station.ident;
    $("vorStationName").textContent = station.name;

    if (station.dme) {
        dmeStation = station;
        $("dmeStation").value = station.ident;
        resetDme();
    }

    updateNavigation();
    updateDme();
}

function tuneVor() {
    const frequency = Number($("vorFrequency").value);

    if (!Number.isFinite(frequency)) return;

    const station = stations.find(item =>
        item.frequency !== null &&
        item.frequency !== undefined &&
        Number(item.frequency) === frequency
    );

    if (!station) {
        $("vorIdent").textContent = "NO STATION";
        $("vorStationName").textContent = "FREQUENCY NOT FOUND";
        $("vorStationSelect").value = "";
        return;
    }

    selectVorStation(station);
}

function selectAircraftFromInput() {
    const query = $("aircraftSearch").value.trim().toLowerCase();

    if (!query) return;

    const callsign = Object.keys(aircraft).find(key => {
        const data = aircraft[key];

        return key.toLowerCase() === query ||
            String(data.playerName || "").toLowerCase() === query;
    });

    if (!callsign) {
        $("aircraftSearch").style.borderColor = "#e15b62";
        return;
    }

    $("aircraftSearch").style.borderColor = "";

    selectedAircraft = callsign;

    previousAltitude = null;
    previousAltitudeTime = null;
    verticalSpeed = 0;

    resetDme();

    refreshAircraft();
    renderAircraftList();
}

function renderAircraftList() {
    const container = $("aircraftList");
    const query = $("aircraftSearch").value.trim().toLowerCase();

    container.innerHTML = "";

    const matches = Object.entries(aircraft).filter(([callsign, data]) => {
        return !query ||
            callsign.toLowerCase().includes(query) ||
            String(data.playerName || "").toLowerCase().includes(query);
    });

    for (const [callsign, data] of matches.slice(0, 30)) {
        const button = document.createElement("button");

        button.className =
            "aircraft-option" +
            (callsign === selectedAircraft ? " active" : "");

        button.textContent =
            `${callsign} | ${data.playerName || "Unknown"}`;

        button.addEventListener("click", () => {
            $("aircraftSearch").value = callsign;
            selectedAircraft = callsign;

            previousAltitude = null;
            previousAltitudeTime = null;
            verticalSpeed = 0;

            resetDme();
            refreshAircraft();
            renderAircraftList();
        });

        container.appendChild(button);
    }
}

$("aircraftSearch").addEventListener("input", renderAircraftList);

// Extract the aircraft map from the response returned by /flights.
function extractAircraft(payload) {
    if (!payload || typeof payload !== "object") {
        throw new Error("The /flights response was not a JSON object.");
    }

    const candidates = [
        payload.aircraft,
        payload.data?.aircraft,
        payload.d?.aircraft,
        payload.d,
        payload.data
    ];

    for (const candidate of candidates) {
        if (
            candidate &&
            typeof candidate === "object" &&
            !Array.isArray(candidate)
        ) {
            return candidate;
        }
    }

    // Some relay versions return the callsign map directly.
    return payload;
}

async function fetchAircraft() {
    if (pollingInProgress) return;

    pollingInProgress = true;

    try {
        const response = await fetch(FLIGHTS_URL, {
            method: "GET",
            cache: "no-store"
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const payload = await response.json();

        aircraft = extractAircraft(payload);

        if (
            selectedAircraft &&
            !aircraft[selectedAircraft]
        ) {
            selectedAircraft = null;
        }

        $("connectionStatus").textContent = "CONNECTED";
        $("connectionStatus").className = "status connected";

        $("lastUpdate").textContent =
            new Date().toLocaleTimeString();

        renderAircraftList();
        refreshAircraft();

    } catch (error) {
        $("connectionStatus").textContent = "DISCONNECTED";
        $("connectionStatus").className = "status disconnected";

        console.error("Flight data request failed:", error);

    } finally {
        pollingInProgress = false;
    }
}

function connectToServer() {
    $("connectionStatus").textContent = "CONNECTING";
    $("connectionStatus").className = "status disconnected";

    fetchAircraft();

    setInterval(fetchAircraft, POLL_INTERVAL);
}

function refreshAircraft() {
    if (!selectedAircraft || !aircraft[selectedAircraft]) return;

    const data = aircraft[selectedAircraft];

    $("callsign").textContent = selectedAircraft;
    $("pilotName").textContent = data.playerName || "---";
    $("aircraftType").textContent = data.aircraftType || "---";

    $("aircraftHeading").textContent =
        Number.isFinite(Number(data.heading))
            ? `${Math.round(Number(data.heading))}°`
            : "---";

    $("aircraftAltitude").textContent =
        Number.isFinite(Number(data.altitude))
            ? `${Math.round(Number(data.altitude)).toLocaleString()} ft`
            : "---";

    $("aircraftSpeed").textContent =
        Number.isFinite(Number(data.speed))
            ? `${Math.round(Number(data.speed) * GAME_KNOT_CONVERSION)} kt`
            : "---";

    if (data.position) {
        $("positionX").textContent = Math.round(data.position.x);
        $("positionY").textContent = Math.round(data.position.y);
    }

    updateFlightInstruments();
    updateNavigation();
    updateDme();
}

function updateFlightInstruments() {
    if (!selectedAircraft || !aircraft[selectedAircraft]) return;

    const data = aircraft[selectedAircraft];

    const heading = Number(data.heading);
    const altitude = Number(data.altitude);
    const speed = Number(data.speed);

    if (!Number.isFinite(heading)) return;

    const hdg = normalizeAngle(heading);

    // HEADING INDICATOR
    $("headingCard").setAttribute(
        "transform",
        `rotate(${-hdg} 110 110)`
    );

    $("headingValue").textContent =
        `${String(Math.round(hdg)).padStart(3, "0")}°`;

    // AIRSPEED
    if (Number.isFinite(speed)) {
        const knots = speed * GAME_KNOT_CONVERSION;

        $("airspeedValue").textContent =
            `${Math.round(knots)} kt`;

        const angle = Math.max(0, Math.min(200, knots)) * 1.35 - 135;

        $("airspeedNeedle").setAttribute(
            "transform",
            `rotate(${angle} 110 110)`
        );
    }

    // ALTIMETER
    if (Number.isFinite(altitude)) {
        const qnhInput = Number($("qnhInput").value);
        const qnh = Number.isFinite(qnhInput)
            ? qnhInput
            : 1013.2;

        const indicatedAltitude =
            altitude + (qnh - 1013.25) * 27;

        $("altitudeValue").textContent =
            `${Math.round(indicatedAltitude).toLocaleString()} ft`;

        $("altimeterNeedle").setAttribute(
            "transform",
            `rotate(${normalizeAngle(indicatedAltitude / 1000 * 360)} 110 110)`
        );

        // VERTICAL SPEED
        const now = Date.now();

        if (previousAltitude !== null && previousAltitudeTime !== null) {
            const elapsed = (now - previousAltitudeTime) / 1000;

            if (elapsed > 0.25 && elapsed < 10) {
                const calculated =
                    ((altitude - previousAltitude) / elapsed) * 60;

                verticalSpeed =
                    verticalSpeed * 0.65 + calculated * 0.35;
            }
        }

        previousAltitude = altitude;
        previousAltitudeTime = now;

        verticalSpeed = Math.max(
            -6000,
            Math.min(6000, verticalSpeed)
        );

        $("vsValue").textContent =
            `${Math.round(verticalSpeed).toLocaleString()} fpm`;

        const vsAngle =
            Math.max(-2000, Math.min(2000, verticalSpeed)) * 0.09;

        $("vsNeedle").setAttribute(
            "transform",
            `rotate(${vsAngle} 110 110)`
        );
    }
}

function updateNavigation() {
    if (!selectedAircraft || !aircraft[selectedAircraft]) return;

    const data = aircraft[selectedAircraft];

    if (!data.position) return;

    const heading = normalizeAngle(Number(data.heading) || 0);

    // VOR CDI
    if (vorStation) {
        const dx = data.position.x - vorStation.x;
        const dy = data.position.y - vorStation.y;

        const radial = normalizeAngle(
            Math.atan2(dx, -dy) * 180 / Math.PI
        );

        const rawDifference = signedAngle(radial - obs);

        const indication =
            Math.abs(rawDifference) < 90 ? "FROM" : "TO";

        let difference = rawDifference;

        if (difference > 90) difference -= 180;
        if (difference < -90) difference += 180;

        const deviation = Math.max(
            -70,
            Math.min(70, -difference * 7)
        );

        $("cdiNeedle").setAttribute(
            "transform",
            `translate(${deviation} 0)`
        );

        $("toFrom").textContent = indication;
        $("vorIdent").textContent = vorStation.ident;
        $("vorRadial").textContent =
            `${String(Math.round(radial)).padStart(3, "0")}°`;
    } else {
        $("toFrom").textContent = "OFF";
        $("vorIdent").textContent = "---";
        $("vorRadial").textContent = "---";
        $("cdiNeedle").setAttribute("transform", "translate(0 0)");
    }

    // RMI
    if (vorStation) {
        const dx = vorStation.x - data.position.x;
        const dy = vorStation.y - data.position.y;

        const bearing = normalizeAngle(
            Math.atan2(dx, -dy) * 180 / Math.PI
        );

        const relativeBearing = signedAngle(bearing - heading);

        $("rmiPointer").setAttribute(
            "transform",
            `rotate(${relativeBearing} 110 110)`
        );

        $("rmiBearing").textContent =
            `${String(Math.round(bearing)).padStart(3, "0")}°`;

        $("rmiIdent").textContent = vorStation.ident;
    } else {
        $("rmiBearing").textContent = "---";
        $("rmiIdent").textContent = "---";
    }

    // HSI
    $("hsiCard").setAttribute(
        "transform",
        `rotate(${-heading} 150 150)`
    );

    $("hsiHeading").textContent =
        `HDG ${String(Math.round(heading)).padStart(3, "0")}°`;

    $("hsiCourse").setAttribute(
        "transform",
        `rotate(${hsiObs - heading} 150 150)`
    );

    if (vorStation) {
        const dx = data.position.x - vorStation.x;
        const dy = data.position.y - vorStation.y;

        const radial = normalizeAngle(
            Math.atan2(dx, -dy) * 180 / Math.PI
        );

        const rawDifference = signedAngle(radial - hsiObs);

        const indication =
            Math.abs(rawDifference) < 90 ? "FROM" : "TO";

        let difference = rawDifference;

        if (difference > 90) difference -= 180;
        if (difference < -90) difference += 180;

        const deviation = Math.max(
            -55,
            Math.min(55, -difference * 5.5)
        );

        $("hsiCdi").setAttribute(
            "transform",
            `translate(${deviation} 0)`
        );

        $("hsiToFrom").textContent = indication;
        $("hsiIdent").textContent = vorStation.ident;
    } else {
        $("hsiCdi").setAttribute("transform", "translate(0 0)");
        $("hsiToFrom").textContent = "OFF";
        $("hsiIdent").textContent = "---";
    }

    $("hsiCourseValue").textContent =
        `${String(Math.round(hsiObs)).padStart(3, "0")}°`;
}

function resetDme() {
    previousDmeDistance = null;
    previousDmeTime = null;
    dmeSpeed = null;
}

function updateDme() {
    if (
        !dmeStation ||
        !selectedAircraft ||
        !aircraft[selectedAircraft]
    ) {
        $("dmeDistance").textContent = "---";
        $("dmeSpeed").textContent = "---";
        $("dmeTime").textContent = "---";
        $("dmeIdent").textContent = "---";
        return;
    }

    const data = aircraft[selectedAircraft];

    if (!data.position) return;

    const dx = data.position.x - dmeStation.x;
    const dy = data.position.y - dmeStation.y;

    const horizontalDistance = Math.sqrt(dx * dx + dy * dy);

    const altitudeFeet = Number(data.altitude) || 0;
    const altitudeStuds = altitudeFeet / FEET_PER_STUD;

    // DME measures slant range, not just horizontal range.
    const slantDistance = Math.sqrt(
        horizontalDistance ** 2 + altitudeStuds ** 2
    );

    const distanceNm = slantDistance / STUDS_PER_NM;

    $("dmeDistance").textContent = distanceNm.toFixed(1);
    $("dmeIdent").textContent = dmeStation.ident;

    const now = Date.now();

    if (previousDmeDistance !== null && previousDmeTime !== null) {
        const elapsedHours = (now - previousDmeTime) / 3600000;

        if (elapsedHours > 0) {
            const calculatedSpeed =
                (distanceNm - previousDmeDistance) / elapsedHours;

            if (calculatedSpeed < 1500) {
                dmeSpeed = calculatedSpeed;
            }
        }
    }

    previousDmeDistance = distanceNm;
    previousDmeTime = now;

    if (dmeSpeed !== null && Number.isFinite(dmeSpeed)) {
        $("dmeSpeed").textContent =
            `${Math.round(dmeSpeed)} kt`;

        if (dmeSpeed > 1) {
            const minutes = distanceNm / dmeSpeed * 60;

            const mins = Math.floor(minutes);
            const secs = Math.round((minutes - mins) * 60);

            $("dmeTime").textContent =
                `${mins}:${String(secs).padStart(2, "0")}`;
        } else {
            $("dmeTime").textContent = "---";
        }
    } else {
        $("dmeSpeed").textContent = "---";
        $("dmeTime").textContent = "---";
    }
}

// STARTUP
initializeInstruments();
loadStations();
connectToServer();