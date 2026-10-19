/**
 * protocols.js - The protocols of the Remote Data panel, in menu order: one
 * adapter class each, which describes itself (ProtocolAdapter.protocol). A
 * new protocol is its adapter file and one line here.
 *
 * @license MIT
 */

import { ERDDAPAdapter } from './ERDDAPAdapter.js';
import { OPeNDAPAdapter } from './OPeNDAPAdapter.js';
import { THREDDSAdapter } from './THREDDSAdapter.js';
import { WMSAdapter } from './WMSAdapter.js';
import { WFSAdapter } from './WFSAdapter.js';
import { WCSAdapter } from './WCSAdapter.js';
import { SOSAdapter } from './SOSAdapter.js';
import { CMEMSAdapter } from './CMEMSAdapter.js';
import { RESTAdapter } from './RESTAdapter.js';

export const PROTOCOLS = [
    ERDDAPAdapter,
    OPeNDAPAdapter,
    THREDDSAdapter,
    WMSAdapter,
    WFSAdapter,
    WCSAdapter,
    SOSAdapter,
    CMEMSAdapter,
    RESTAdapter,
];
