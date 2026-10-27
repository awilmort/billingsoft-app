// DGII's own Java signing sample ("Firmado de e-CF", DGII, March 2023, pp. 13-16), run as a
// reference to compare BillingSoft's signer against (implementation plan 2.2,
// backend/src/modules/dgii/XMLDSIG_VERIFICATION.md). Not part of the application or its tests:
// it produced the reference documents in this directory.
//
// The one change from DGII's sample: it parses with Oracle's xmlparserv2 and
// setPreserveWhitespace(false); this uses the JDK's own parser and removes whitespace-only text
// nodes, which is what that setting does. Signing itself is DGII's code, unchanged.
//
//   java DgiiReferenceSigner.java <document.xml> <certificate.p12> <password> > signed.xml
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.Serializable;
import java.io.StringWriter;
import java.security.KeyStore;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import javax.xml.crypto.dsig.CanonicalizationMethod;
import javax.xml.crypto.dsig.DigestMethod;
import javax.xml.crypto.dsig.Reference;
import javax.xml.crypto.dsig.SignedInfo;
import javax.xml.crypto.dsig.Transform;
import javax.xml.crypto.dsig.XMLSignature;
import javax.xml.crypto.dsig.XMLSignatureFactory;
import javax.xml.crypto.dsig.dom.DOMSignContext;
import javax.xml.crypto.dsig.keyinfo.KeyInfo;
import javax.xml.crypto.dsig.keyinfo.KeyInfoFactory;
import javax.xml.crypto.dsig.keyinfo.X509Data;
import javax.xml.crypto.dsig.spec.C14NMethodParameterSpec;
import javax.xml.crypto.dsig.spec.TransformParameterSpec;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.transform.OutputKeys;
import javax.xml.transform.TransformerFactory;
import javax.xml.transform.dom.DOMSource;
import javax.xml.transform.stream.StreamResult;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;

public class DgiiReferenceSigner {
  private static final String algoritmoSignatureMethod =
      "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";

  public static void main(String[] args) throws Exception {
    try (InputStream xml = new FileInputStream(args[0]);
        InputStream p12 = new FileInputStream(args[1])) {
      Element signed = SignXML(xml, p12, args[2]);
      var transformer = TransformerFactory.newInstance().newTransformer();
      transformer.setOutputProperty(OutputKeys.OMIT_XML_DECLARATION, "yes");
      StringWriter out = new StringWriter();
      transformer.transform(new DOMSource(signed), new StreamResult(out));
      System.out.print(out);
    }
  }

  /** setPreserveWhitespace(false): drop whitespace-only text nodes. */
  private static void removeWhitespace(Node node) {
    for (Node child = node.getFirstChild(); child != null; ) {
      Node next = child.getNextSibling();
      if (child.getNodeType() == Node.TEXT_NODE && child.getNodeValue().isBlank()) {
        node.removeChild(child);
      } else {
        removeWhitespace(child);
      }
      child = next;
    }
  }

  // From here on: DGII's sample, unchanged except for the parser lines marked below.
  public static Element SignXML(InputStream streamXML, InputStream streamCerticate,
      String passwordCertificate) throws Exception {
    XMLSignatureFactory fac = XMLSignatureFactory.getInstance("DOM");

    Reference ref = fac.newReference("", fac.newDigestMethod(DigestMethod.SHA256, null),
        Collections.singletonList(fac.newTransform(Transform.ENVELOPED,
            (TransformParameterSpec) null)),
        null,
        null);

    SignedInfo si = fac.newSignedInfo(fac.newCanonicalizationMethod(
            CanonicalizationMethod.INCLUSIVE, (C14NMethodParameterSpec) null),
        fac.newSignatureMethod(algoritmoSignatureMethod, null),
        Collections.singletonList(ref));

    KeyStore ks = KeyStore.getInstance("PKCS12");
    ks.load(streamCerticate, passwordCertificate.toCharArray());
    String param = ks.aliases().nextElement();

    KeyStore.PrivateKeyEntry keyEntry = (KeyStore.PrivateKeyEntry) ks
        .getEntry(param, new KeyStore.PasswordProtection(passwordCertificate.toCharArray()));

    X509Certificate cert = (X509Certificate) keyEntry.getCertificate();

    KeyInfoFactory kinfoFactory = fac.getKeyInfoFactory();

    List<Serializable> x509Content = new ArrayList<Serializable>();
    x509Content.add(cert);

    X509Data x509d = kinfoFactory.newX509Data(x509Content);
    KeyInfo kinfo = kinfoFactory.newKeyInfo(Collections.singletonList(x509d));

    // Parser: the JDK's, namespace-aware, in place of xmlparserv2 (see the header).
    DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
    dbf.setNamespaceAware(true);
    Document xml = dbf.newDocumentBuilder().parse(streamXML);
    removeWhitespace(xml);

    Element xmlRoot = xml.getDocumentElement();

    DOMSignContext dsc = new DOMSignContext(keyEntry.getPrivateKey(), xmlRoot);

    XMLSignature signature = fac.newXMLSignature(si, kinfo);

    signature.sign(dsc);
    return xmlRoot;
  }
}
