const forge = require('node-forge');
const fs = require('fs');
const path = require('path');

class CertManager {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.caKey = null;
    this.caCert = null;
    this.certCache = new Map();
    this.certsDir = path.join(dataDir, 'certs');
  }

  init() {
    if (!fs.existsSync(this.certsDir)) {
      fs.mkdirSync(this.certsDir, { recursive: true });
    }

    const caKeyPath = path.join(this.certsDir, 'ca.key.pem');
    const caCertPath = path.join(this.certsDir, 'ca.cert.pem');

    if (fs.existsSync(caKeyPath) && fs.existsSync(caCertPath)) {
      this.caKey = forge.pki.privateKeyFromPem(fs.readFileSync(caKeyPath, 'utf8'));
      this.caCert = forge.pki.certificateFromPem(fs.readFileSync(caCertPath, 'utf8'));
    } else {
      this._generateCA();
      fs.writeFileSync(caKeyPath, forge.pki.privateKeyToPem(this.caKey));
      fs.writeFileSync(caCertPath, forge.pki.certificateToPem(this.caCert));
    }
  }

  _generateCA() {
    const keys = forge.pki.rsa.generateKeyPair(2048);
    const cert = forge.pki.createCertificate();

    cert.publicKey = keys.publicKey;
    cert.serialNumber = this._randomSerial();
    cert.validity.notBefore = new Date();
    cert.validity.notAfter = new Date();
    cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 10);

    const attrs = [
      { name: 'commonName', value: 'Sniffly Root CA' },
      { name: 'organizationName', value: 'Sniffly Proxy' },
      { name: 'countryName', value: 'US' }
    ];

    cert.setSubject(attrs);
    cert.setIssuer(attrs);
    cert.setExtensions([
      { name: 'basicConstraints', cA: true, critical: true },
      {
        name: 'keyUsage',
        keyCertSign: true,
        digitalSignature: true,
        cRLSign: true,
        critical: true
      },
      {
        name: 'subjectKeyIdentifier'
      }
    ]);

    cert.sign(keys.privateKey, forge.md.sha256.create());

    this.caKey = keys.privateKey;
    this.caCert = cert;
  }

  _randomSerial() {
    let serial = '';
    for (let i = 0; i < 16; i++) {
      serial += Math.floor(Math.random() * 16).toString(16);
    }
    return serial;
  }

  getCertForHost(hostname) {
    if (this.certCache.has(hostname)) {
      return this.certCache.get(hostname);
    }

    const keys = forge.pki.rsa.generateKeyPair(2048);
    const cert = forge.pki.createCertificate();

    cert.publicKey = keys.publicKey;
    cert.serialNumber = this._randomSerial();
    cert.validity.notBefore = new Date();
    cert.validity.notBefore.setDate(cert.validity.notBefore.getDate() - 1);
    cert.validity.notAfter = new Date();
    cert.validity.notAfter.setFullYear(cert.validity.notAfter.getFullYear() + 1);

    cert.setSubject([{ name: 'commonName', value: hostname }]);
    cert.setIssuer(this.caCert.subject.attributes);

    // Determine if hostname is an IP address
    const isIp = /^[\d.]+$/.test(hostname) || hostname.includes(':');
    const altNames = isIp
      ? [{ type: 7, ip: hostname }]       // IP address
      : [{ type: 2, value: hostname }];   // DNS name

    cert.setExtensions([
      { name: 'basicConstraints', cA: false, critical: true },
      {
        name: 'keyUsage',
        digitalSignature: true,
        keyEncipherment: true,
        critical: true
      },
      {
        name: 'extKeyUsage',
        serverAuth: true,
        clientAuth: true
      },
      {
        name: 'subjectAltName',
        altNames: altNames
      },
      {
        name: 'authorityKeyIdentifier',
        keyIdentifier: true,
        authorityCertIssuer: true,
        serialNumber: true
      }
    ]);

    cert.sign(this.caKey, forge.md.sha256.create());

    const result = {
      key: forge.pki.privateKeyToPem(keys.privateKey),
      cert: forge.pki.certificateToPem(cert)
    };

    this.certCache.set(hostname, result);
    return result;
  }

  getCACertPath() {
    return path.join(this.certsDir, 'ca.cert.pem');
  }
}

module.exports = CertManager;
