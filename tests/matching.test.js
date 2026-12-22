import test from "node:test";
import assert from "node:assert/strict";
import { isEceCandidate, matchesWholeTerm, scoreEceRole } from "../src/matching.js";

// 50 real titles from the supplied Discord sample and public Summer2027 feed, labeled by whether the title alone is
// sufficiently specific for the first ECE-focused notifier.
const TITLE_CASES = [
  ["Electrical Engineer Intern", true], // RTX
  ["FPGA Electrical Design Engineer Intern", true], // RTX
  ["Digital Design Electrical Engineer Intern", true], // RTX
  ["FPGA Intern", true], // Astranis
  ["FPGA Verification Intern", true], // MDA
  ["SI Hardware RTL Design Engineer Intern", true], // Tesla
  ["SI Hardware Design Verification Engineer Intern", true], // Tesla
  ["SI Hardware Silicon Validation Engineer Intern", true], // Tesla
  ["Avionics Embedded Software Engineer Intern", true], // Summer2027 feed
  ["Embedded Software Engineer Intern", true], // Analog Devices
  ["Embedded Systems Co-op", true], // Analog Devices
  ["Firmware Intern", true], // Etched
  ["Firmware Engineer Intern, Embedded Software Engineering, Embedded Firmware and SDK Development", true], // Qualcomm
  ["Firmware Engineer Co-op", true], // AMD
  ["Firmware/Embedded Software Engineering Intern", true], // Qualcomm
  ["Firmware Engineer Intern", true], // Resideo
  ["Firmware Engineer Intern, SCO2", true], // Astera Labs
  ["Firmware Engineer Intern, Leo", true], // Astera Labs
  ["Embedded Firmware Engineering Intern", true], // Lutron
  ["Embedded Software Intern, Communications", true], // OTTO Engineering
  ["Embedded Software Engineer Intern, High Voltage Systems", true], // Tesla
  ["Embedded Software Engineer Intern, Optimus", true], // Tesla
  ["Embedded Software Engineer Intern, Silicon Development", true], // Tesla
  ["Semiconductor Engineering Intern", true], // Aerospace Corporation
  ["SRAM Design Engineer Intern", true], // Samsung Semiconductor
  ["SSD Firmware Development Intern", true], // Samsung Semiconductor
  ["SSD Firmware Engineer Intern", true], // Samsung Semiconductor
  ["Semiconductor Engineer Intern", true], // Honeywell Aerospace
  ["Electrical Design and Embedded Software Engineer Intern", true], // Dana
  ["Electrical Design and Embedded Software Intern", true], // Dana
  ["Embedded Machine Learning Engineer Intern", true], // Enovation Controls
  ["Advanced Controls Intern, Automated Vehicle Diagnostics", true], // Paccar
  ["Guidance, Navigation, & Controls (GNC) Intern", true], // Summer2027 feed
  ["Chassis Validation Engineer Intern, Vehicle Firmware", true], // Tesla
  ["Electrical Design Automation Intern, AI & EDA Automation", true], // FormFactor
  ["Computer Engineering Intern", true], // Parsons
  ["FPGA Technology Intern", true], // Cantor Fitzgerald
  ["Controls Support Engineer Intern", true], // Vanderlande Industries
  ["Design for Test Intern", true], // Marvell
  ["Design Verification Intern", true], // Marvell
  ["Validation Engineer Intern", true], // onsemi
  ["WWAN Cellular Engineer Intern", true], // Zebra Technologies
  ["System Engineer Intern, HBM", false],
  ["Clean Transportation Intern", false],
  ["Solar Intern", false],
  ["Software Engineer Intern", false],
  ["Product Management Intern - Card Tech", false],
  ["Finance Data Analyst Intern - Finance", false],
  ["Markets Analyst Intern - Quantitative Analysis", false],
  ["Front End Developer & UI/UX Designer Intern", false]
];

test("50-title ECE relevance regression set", async (t) => {
  for (const [title, expected] of TITLE_CASES) {
    await t.test(`${expected ? "YES" : "NO"}: ${title}`, () => {
      assert.equal(isEceCandidate({ title }), expected, JSON.stringify(scoreEceRole({ title })));
    });
  }
});

test("whole-word matching avoids accidental substring hits", () => {
  assert.equal(matchesWholeTerm("airflow platform engineer intern", "rf"), false);
  assert.equal(matchesWholeTerm("radio frequency engineer", "rf"), false);
  assert.equal(matchesWholeTerm("rf engineer intern", "rf"), true);
  assert.equal(matchesWholeTerm("circuits engineer", "circuit"), false);
  assert.equal(matchesWholeTerm("circuits engineer", "circuits"), true);
});

test("requested specialist terms are recognized as whole terms", () => {
  for (const title of ["RF Engineer Intern", "Analog Design Intern", "Signal Integrity Intern", "Avionics Systems Intern"]) {
    assert.equal(isEceCandidate({ title }), true, title);
  }
});

test("generic engineering labels are not treated as ECE matches", () => {
  assert.equal(isEceCandidate({ title: "Engineering Intern" }), false);
  assert.equal(isEceCandidate({ title: "Engineering Co-op" }), false);
});

test("job description can supply ECE context for a broad title", () => {
  assert.equal(
    isEceCandidate({ title: "Engineering Intern", description: "Work with FPGA verification and PCB design." }),
    true
  );
});
