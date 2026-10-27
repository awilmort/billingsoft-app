// Verifies signed DGII documents with the JDK's own XML-DSig implementation (javax.xml.crypto.dsig,
// the one DGII's Java sample signs with): an XML-DSig verifier independent of the xml-crypto
// library BillingSoft's signer uses (implementation plan 2.4,
// backend/src/modules/dgii/XMLDSIG_VERIFICATION.md). Not part of the application or its tests.
//
// Each document is verified as received, with the certificate in its own KeyInfo, whose subject is
// printed so it can be checked. Exits 1 when any document fails.
//
//   java DgiiReferenceVerifier.java <signed.xml>...
import java.io.FileInputStream;
import java.io.InputStream;
import java.security.Key;
import java.security.cert.X509Certificate;
import javax.xml.crypto.AlgorithmMethod;
import javax.xml.crypto.KeySelector;
import javax.xml.crypto.KeySelectorException;
import javax.xml.crypto.KeySelectorResult;
import javax.xml.crypto.XMLCryptoContext;
import javax.xml.crypto.dsig.Reference;
import javax.xml.crypto.dsig.XMLSignature;
import javax.xml.crypto.dsig.XMLSignatureFactory;
import javax.xml.crypto.dsig.dom.DOMValidateContext;
import javax.xml.crypto.dsig.keyinfo.KeyInfo;
import javax.xml.crypto.dsig.keyinfo.X509Data;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;
import org.w3c.dom.NodeList;

public class DgiiReferenceVerifier {
  /** The certificate in KeyInfo/X509Data: the only key DGII's documents carry. */
  private static class X509KeySelector extends KeySelector {
    X509Certificate certificate;

    @Override
    public KeySelectorResult select(KeyInfo keyInfo, Purpose purpose, AlgorithmMethod method,
        XMLCryptoContext context) throws KeySelectorException {
      for (Object info : keyInfo.getContent()) {
        if (!(info instanceof X509Data)) continue;
        for (Object item : ((X509Data) info).getContent()) {
          if (item instanceof X509Certificate) {
            certificate = (X509Certificate) item;
            Key key = certificate.getPublicKey();
            return () -> key;
          }
        }
      }
      throw new KeySelectorException("No X509Certificate in KeyInfo");
    }
  }

  public static void main(String[] args) throws Exception {
    boolean allValid = true;
    for (String path : args) {
      DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
      dbf.setNamespaceAware(true);
      Document document;
      try (InputStream xml = new FileInputStream(path)) {
        document = dbf.newDocumentBuilder().parse(xml);
      }
      NodeList signatures = document.getElementsByTagNameNS(XMLSignature.XMLNS, "Signature");
      if (signatures.getLength() != 1) {
        System.out.println("INVALID " + path + ": " + signatures.getLength() + " signatures");
        allValid = false;
        continue;
      }

      X509KeySelector keySelector = new X509KeySelector();
      DOMValidateContext context = new DOMValidateContext(keySelector, signatures.item(0));
      XMLSignature signature =
          XMLSignatureFactory.getInstance("DOM").unmarshalXMLSignature(context);
      boolean valid = signature.validate(context);
      allValid &= valid;

      StringBuilder detail = new StringBuilder();
      detail.append("signature value ")
          .append(signature.getSignatureValue().validate(context) ? "ok" : "BAD");
      for (Object reference : signature.getSignedInfo().getReferences()) {
        detail.append(", reference digest ")
            .append(((Reference) reference).validate(context) ? "ok" : "BAD");
      }
      System.out.println((valid ? "VALID   " : "INVALID ") + path + " (" + detail + "; signed by "
          + keySelector.certificate.getSubjectX500Principal() + ")");
    }
    System.exit(allValid ? 0 : 1);
  }
}
